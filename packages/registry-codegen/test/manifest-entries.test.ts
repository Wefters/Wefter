import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extractRequiredPluginConfigKeys, mergeManifestEntries } from "../src/manifest-entries.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";
import { PluginManifestSchema, type ManifestEntry } from "../src/schema/plugin-schema.js";

function pluginWithEntries(name: string, entries: ManifestEntry[]): DiscoveredPlugin {
  return {
    packageDir: `/fake/${name}`,
    manifest: {
      name,
      permissions: { android: [], ios: {} },
      nativeDependencies: {},
      android: { manifestEntries: entries },
      methods: [],
      hooks: [],
      events: [],
    },
  };
}

const AUTH_ACTIVITY: ManifestEntry = {
  type: "activity",
  name: ".BrowserAuthActivity",
  exported: true,
  intentFilters: [
    {
      action: "android.intent.action.VIEW",
      categories: ["android.intent.category.DEFAULT", "android.intent.category.BROWSABLE"],
      data: { scheme: "${appScheme}" },
    },
  ],
};

const INITIAL_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application android:label="Wefter">
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>

</manifest>
`;

let tmpDir: string;
let manifestPath: string;

afterEach(() => {
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
});

function setup(): void {
  tmpDir = mkdtempSync(join(tmpdir(), "wefter-manifest-entries-"));
  manifestPath = join(tmpDir, "AndroidManifest.xml");
  writeFileSync(manifestPath, INITIAL_MANIFEST);
}

describe("mergeManifestEntries", () => {
  it("weaves an activity with a resolved intent-filter as a child of <application>", () => {
    setup();

    mergeManifestEntries([pluginWithEntries("browser", [AUTH_ACTIVITY])], manifestPath, { appScheme: "myapp" });

    const result = readFileSync(manifestPath, "utf-8");
    expect(result).toContain("<activity");
    expect(result).toContain('android:name=".BrowserAuthActivity"');
    expect(result).toContain('android:exported="true"');
    expect(result).toContain('<action android:name="android.intent.action.VIEW" />');
    expect(result).toContain('<category android:name="android.intent.category.DEFAULT" />');
    expect(result).toContain('<category android:name="android.intent.category.BROWSABLE" />');
    expect(result).toContain('<data android:scheme="myapp" />');

    const applicationOpenIndex = result.indexOf("<application");
    const applicationCloseIndex = result.indexOf("</application>");
    const activityIndex = result.indexOf('android:name=".BrowserAuthActivity"');
    expect(activityIndex).toBeGreaterThan(applicationOpenIndex);
    expect(activityIndex).toBeLessThan(applicationCloseIndex);
  });

  it("throws a clear error naming the missing pluginConfig key instead of silently omitting the entry", () => {
    setup();

    expect(() => mergeManifestEntries([pluginWithEntries("browser", [AUTH_ACTIVITY])], manifestPath, {})).toThrow(
      /appScheme/,
    );
  });

  it("replaces the existing marked block on a second run instead of duplicating it", () => {
    setup();

    mergeManifestEntries([pluginWithEntries("browser", [AUTH_ACTIVITY])], manifestPath, { appScheme: "myapp" });
    mergeManifestEntries([], manifestPath, {});

    const result = readFileSync(manifestPath, "utf-8");
    const markerCount = result.split("<!-- WEFTER-COMPONENTS-START -->").length - 1;
    expect(markerCount).toBe(1);
    expect(result).not.toContain("BrowserAuthActivity");
  });

  it("returns which entries were added, including their exported flag", () => {
    setup();

    const added = mergeManifestEntries([pluginWithEntries("browser", [AUTH_ACTIVITY])], manifestPath, {
      appScheme: "myapp",
    });

    expect(added).toEqual([{ pluginName: "browser", type: "activity", name: ".BrowserAuthActivity", exported: true }]);
  });

  it("writes the launch mode when an entry sets one", () => {
    setup();

    mergeManifestEntries(
      [pluginWithEntries("browser", [{ ...AUTH_ACTIVITY, launchMode: "singleTask" }])],
      manifestPath,
      {
        appScheme: "myapp",
      },
    );

    expect(readFileSync(manifestPath, "utf-8")).toContain('android:launchMode="singleTask"');
  });

  it("leaves the launch mode out when an entry does not set one", () => {
    setup();

    mergeManifestEntries([pluginWithEntries("browser", [AUTH_ACTIVITY])], manifestPath, { appScheme: "myapp" });

    expect(readFileSync(manifestPath, "utf-8")).not.toContain("android:launchMode");
  });

  it("leaves ${applicationId} for Gradle to fill per build flavor", () => {
    setup();
    const entry: ManifestEntry = {
      ...AUTH_ACTIVITY,
      intentFilters: [{ ...AUTH_ACTIVITY.intentFilters[0], data: { scheme: "${applicationId}.auth" } }],
    };

    mergeManifestEntries([pluginWithEntries("browser", [entry])], manifestPath, {});

    expect(readFileSync(manifestPath, "utf-8")).toContain('android:scheme="${applicationId}.auth"');
  });

  it("writes an empty marker block when no plugin declares any manifest entries", () => {
    setup();

    mergeManifestEntries([], manifestPath, {});

    const result = readFileSync(manifestPath, "utf-8");
    expect(result).toContain("<!-- WEFTER-COMPONENTS-START -->");
    expect(result).toContain("<!-- WEFTER-COMPONENTS-END -->");
  });
});

describe("extractRequiredPluginConfigKeys", () => {
  it("finds a placeholder referenced in an intent-filter's data block", () => {
    const keys = extractRequiredPluginConfigKeys(pluginWithEntries("browser", [AUTH_ACTIVITY]).manifest);
    expect(keys).toEqual(["appScheme"]);
  });

  it("returns an empty array for a plugin with no manifestEntries at all", () => {
    const keys = extractRequiredPluginConfigKeys(pluginWithEntries("browser", []).manifest);
    expect(keys).toEqual([]);
  });

  it("does not ask pluginConfig for Gradle's ${applicationId}", () => {
    const entry: ManifestEntry = {
      ...AUTH_ACTIVITY,
      intentFilters: [{ ...AUTH_ACTIVITY.intentFilters[0], data: { scheme: "${applicationId}.auth" } }],
    };
    const keys = extractRequiredPluginConfigKeys(pluginWithEntries("browser", [entry]).manifest);
    expect(keys).toEqual([]);
  });

  it("returns an empty array when the entry has no placeholders", () => {
    const entry: ManifestEntry = {
      type: "activity",
      name: ".SomeActivity",
      exported: false,
      intentFilters: [{ action: "android.intent.action.VIEW", categories: [], data: { scheme: "fixed-scheme" } }],
    };
    const keys = extractRequiredPluginConfigKeys(pluginWithEntries("browser", [entry]).manifest);
    expect(keys).toEqual([]);
  });
});

/** Parses entries through the schema, as scanPlugins does, so defaults and checks apply. */
function parsedPlugin(name: string, entries: unknown[]): DiscoveredPlugin {
  return {
    packageDir: `/fake/${name}`,
    manifest: PluginManifestSchema.parse({ name, manifestVersion: 2, android: { manifestEntries: entries } }),
  };
}

describe("mergeManifestEntries: services, receivers and providers", () => {
  it("renders a service with its intent filter", () => {
    setup();
    mergeManifestEntries(
      [
        parsedPlugin("push", [
          {
            type: "service",
            name: ".PushMessagingService",
            intentFilters: [{ action: "com.google.firebase.MESSAGING_EVENT" }],
          },
        ]),
      ],
      manifestPath,
    );

    expect(readFileSync(manifestPath, "utf-8")).toContain(
      [
        "        <service",
        '            android:name=".PushMessagingService"',
        '            android:exported="false">',
        "            <intent-filter>",
        '                <action android:name="com.google.firebase.MESSAGING_EVENT" />',
        "            </intent-filter>",
        "        </service>",
      ].join("\n"),
    );
  });

  it("renders a foreground service type, and an exported receiver", () => {
    setup();
    mergeManifestEntries(
      [
        parsedPlugin("sync", [
          { type: "service", name: ".SyncService", foregroundServiceType: "dataSync|mediaPlayback" },
          {
            type: "receiver",
            name: ".SyncBootReceiver",
            exported: true,
            intentFilters: [{ action: "android.intent.action.BOOT_COMPLETED" }],
          },
        ]),
      ],
      manifestPath,
    );

    const manifest = readFileSync(manifestPath, "utf-8");
    expect(manifest).toContain('android:foregroundServiceType="dataSync|mediaPlayback"');
    expect(manifest).toContain(
      '<receiver\n            android:name=".SyncBootReceiver"\n            android:exported="true">',
    );
  });

  it("renders a provider with authorities, grantUriPermissions and meta-data, filling placeholders", () => {
    setup();
    mergeManifestEntries(
      [
        parsedPlugin("pdf", [
          {
            type: "provider",
            name: "androidx.core.content.FileProvider",
            authorities: "${applicationId}.pdf.${suffix}",
            grantUriPermissions: true,
            metaData: [
              { name: "android.support.FILE_PROVIDER_PATHS", resource: "@xml/pdf_paths" },
              { name: "com.example.KEY", value: "${apiKey}" },
            ],
          },
        ]),
      ],
      manifestPath,
      { suffix: "files", apiKey: "k-123" },
    );

    expect(readFileSync(manifestPath, "utf-8")).toContain(
      [
        "        <provider",
        '            android:name="androidx.core.content.FileProvider"',
        '            android:authorities="${applicationId}.pdf.files"',
        '            android:grantUriPermissions="true"',
        '            android:exported="false">',
        '            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/pdf_paths" />',
        '            <meta-data android:name="com.example.KEY" android:value="k-123" />',
        "        </provider>",
      ].join("\n"),
    );
  });

  it("fails when two plugins declare the same component class, naming both", () => {
    setup();
    const entry = { type: "receiver", name: ".AlarmReceiver" };
    expect(() =>
      mergeManifestEntries([parsedPlugin("alarms", [entry]), parsedPlugin("reminders", [entry])], manifestPath),
    ).toThrow(/Plugins "alarms" and "reminders" both declare the component "\.AlarmReceiver"/);
  });

  it("fails when two providers share an authority", () => {
    setup();
    const provider = (name: string) => ({ type: "provider", name, authorities: "${applicationId}.files" });
    expect(() =>
      mergeManifestEntries(
        [parsedPlugin("a", [provider(".AProvider")]), parsedPlugin("b", [provider(".BProvider")])],
        manifestPath,
      ),
    ).toThrow(/both declare the provider authority "\$\{applicationId\}\.files"/);
  });

  it("fails when a plugin declares a component or authority the shell already has", () => {
    setup();
    expect(() =>
      mergeManifestEntries(
        [
          parsedPlugin("files", [
            { type: "provider", name: ".FilesProvider", authorities: "${applicationId}.wefter.files" },
          ]),
        ],
        manifestPath,
      ),
    ).toThrow(/WefterFiles\.uriFor/);
  });
});

describe("extractRequiredPluginConfigKeys: provider fields", () => {
  it("finds placeholders in authorities and meta-data values and resources", () => {
    const { manifest } = parsedPlugin("maps", [
      {
        type: "provider",
        name: ".MapsProvider",
        authorities: "${applicationId}.${mapsAuthority}",
        metaData: [
          { name: "com.google.android.geo.API_KEY", value: "${mapsApiKey}" },
          { name: "icon", resource: "@drawable/${iconName}" },
        ],
      },
    ]);
    expect(extractRequiredPluginConfigKeys(manifest).sort()).toEqual(["iconName", "mapsApiKey", "mapsAuthority"]);
  });
});

describe("manifest entry schema", () => {
  const parse = (entry: Record<string, unknown>) =>
    PluginManifestSchema.safeParse({ name: "x", android: { manifestEntries: [entry] } });
  const message = (entry: Record<string, unknown>) => {
    const result = parse(entry);
    return result.success ? "" : result.error.message;
  };

  it("allows each field only on its type", () => {
    expect(message({ type: "service", name: ".S", launchMode: "singleTop" })).toContain(
      'is only allowed on a \\"activity\\" entry, not a \\"service\\"',
    );
    expect(message({ type: "activity", name: ".A", foregroundServiceType: "dataSync" })).toContain(
      'is only allowed on a \\"service\\" entry',
    );
    expect(message({ type: "receiver", name: ".R", authorities: "x" })).toContain(
      'is only allowed on a \\"provider\\" entry',
    );
  });

  it("requires authorities on a provider", () => {
    expect(message({ type: "provider", name: ".P" })).toContain('is required on a \\"provider\\" entry');
  });

  it("allows a fully qualified class name only on a provider", () => {
    expect(parse({ type: "provider", name: "androidx.core.content.FileProvider", authorities: "a" }).success).toBe(
      true,
    );
    expect(message({ type: "service", name: "com.example.Service" })).toContain(
      "single-segment relative class reference",
    );
  });

  it("rejects an unknown foreground service type", () => {
    expect(message({ type: "service", name: ".S", foregroundServiceType: "dataSync|teleport" })).toContain(
      '\\"teleport\\" is not a foreground service type',
    );
  });

  it("needs exactly one of value or resource on meta-data", () => {
    expect(message({ type: "service", name: ".S", metaData: [{ name: "k" }] })).toContain(
      'needs exactly one of \\"value\\" or \\"resource\\"',
    );
    expect(
      message({ type: "service", name: ".S", metaData: [{ name: "k", value: "a", resource: "@xml/b" }] }),
    ).toContain("needs exactly one");
  });
});
