import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  extractRequiredPluginConfigKeys,
  mergeApplicationExtras,
  mergeApplicationMetaData,
  mergeQueries,
} from "../src/manifest-entries.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

function plugin(name: string, android: Record<string, unknown>): DiscoveredPlugin {
  return { packageDir: `/fake/${name}`, manifest: PluginManifestSchema.parse({ name, manifestVersion: 3, android }) };
}

const maps = plugin("maps", {
  metaData: [{ name: "com.google.android.geo.API_KEY", value: "${mapsApiKey}" }],
  queries: { packages: ["com.google.android.apps.maps"] },
});
const push = plugin("push", {
  metaData: [{ name: "com.google.firebase.messaging.default_notification_icon", resource: "@drawable/push_ic_stat" }],
  queries: {
    intents: [{ action: "android.intent.action.VIEW", data: { scheme: "https" } }],
  },
});

describe("android.metaData and android.queries schema", () => {
  it("rejects a package name that isn't one", () => {
    expect(PluginManifestSchema.safeParse({ name: "x", android: { queries: { packages: ["wallet"] } } }).success).toBe(
      false,
    );
  });

  it("needs exactly one of value and resource", () => {
    expect(PluginManifestSchema.safeParse({ name: "x", android: { metaData: [{ name: "a" }] } }).success).toBe(false);
  });
});

describe("mergeApplicationMetaData", () => {
  it("fills placeholders from pluginConfig and sorts by name", () => {
    expect(mergeApplicationMetaData([maps, push], { mapsApiKey: "KEY" })).toEqual([
      { name: "com.google.android.geo.API_KEY", value: "KEY", resource: undefined, pluginNames: ["maps"] },
      {
        name: "com.google.firebase.messaging.default_notification_icon",
        value: undefined,
        resource: "@drawable/push_ic_stat",
        pluginNames: ["push"],
      },
    ]);
  });

  it("fails when a placeholder has no pluginConfig value", () => {
    expect(() => mergeApplicationMetaData([maps])).toThrow(
      /android.metaData "com.google.android.geo.API_KEY" references "\$\{mapsApiKey\}"/,
    );
  });

  it("allows the same name with the same value, and fails on different values", () => {
    const a = plugin("a", { metaData: [{ name: "sdk.flag", value: "on" }] });
    const b = plugin("b", { metaData: [{ name: "sdk.flag", value: "on" }] });
    const c = plugin("c", { metaData: [{ name: "sdk.flag", value: "off" }] });
    expect(mergeApplicationMetaData([a, b])[0].pluginNames).toEqual(["a", "b"]);
    expect(() => mergeApplicationMetaData([a, c])).toThrow(/Android meta-data conflict:[\s\S]*"sdk.flag": "a" and "c"/);
  });

  it("lets the app replace a value, settle a conflict, add one, or remove one", () => {
    const a = plugin("a", { metaData: [{ name: "sdk.flag", value: "on" }] });
    const c = plugin("c", {
      metaData: [
        { name: "sdk.flag", value: "off" },
        { name: "sdk.other", value: "x" },
      ],
    });
    expect(
      mergeApplicationMetaData(
        [a, c],
        {},
        { "sdk.flag": { value: "app" }, "sdk.other": null, "app.icon": { resource: "@mipmap/ic" } },
      ),
    ).toEqual([
      { name: "app.icon", resource: "@mipmap/ic", pluginNames: [] },
      { name: "sdk.flag", value: "app", pluginNames: ["a"] },
    ]);
  });
});

describe("mergeQueries", () => {
  it("joins packages (sorted) and intents without repeats", () => {
    const again = plugin("again", {
      queries: {
        packages: ["com.google.android.apps.maps", "com.example.wallet"],
        intents: [{ action: "android.intent.action.VIEW", data: { scheme: "https" } }],
      },
    });
    expect(mergeQueries([maps, push, again])).toEqual({
      packages: ["com.example.wallet", "com.google.android.apps.maps"],
      intents: [{ action: "android.intent.action.VIEW", categories: [], data: { scheme: "https" } }],
    });
  });

  it("fills placeholders in intent data", () => {
    const wallet = plugin("wallet", {
      queries: { intents: [{ action: "VIEW", data: { scheme: "${walletScheme}" } }] },
    });
    expect(mergeQueries([wallet], { walletScheme: "pay" }).intents[0].data).toEqual({ scheme: "pay" });
  });
});

describe("extractRequiredPluginConfigKeys", () => {
  it("includes keys from application meta-data and query intents", () => {
    const wallet = plugin("wallet", {
      metaData: [{ name: "a", value: "${apiKey}" }],
      queries: { intents: [{ action: "VIEW", data: { host: "${host}.${applicationId}" } }] },
    });
    expect(extractRequiredPluginConfigKeys(wallet.manifest).sort()).toEqual(["apiKey", "host"]);
  });
});

describe("mergeApplicationExtras", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function manifestFile(content: string): string {
    dir = mkdtempSync(join(tmpdir(), "wefter-extras-"));
    const path = join(dir, "AndroidManifest.xml");
    writeFileSync(path, content);
    return path;
  }

  const WITH_MARKERS = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <!-- WEFTER-QUERIES-START -->
    <!-- WEFTER-QUERIES-END -->

    <application android:label="App">
        <!-- WEFTER-METADATA-START -->
        <!-- WEFTER-METADATA-END -->
    </application>
</manifest>
`;

  it("writes meta-data inside <application> and one <queries> before it, replaced on every run", () => {
    const path = manifestFile(WITH_MARKERS);
    const result = mergeApplicationExtras([maps, push], path, { mapsApiKey: "K&Y" });
    expect(result.metaData.map((m) => m.name)).toHaveLength(2);
    const content = readFileSync(path, "utf-8");
    expect(content).toContain(
      `    <!-- WEFTER-QUERIES-START -->
    <queries>
        <package android:name="com.google.android.apps.maps" />
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <data android:scheme="https" />
        </intent>
    </queries>
    <!-- WEFTER-QUERIES-END -->`,
    );
    expect(content).toContain(
      `        <!-- WEFTER-METADATA-START -->
        <meta-data android:name="com.google.android.geo.API_KEY" android:value="K&amp;Y" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/push_ic_stat" />
        <!-- WEFTER-METADATA-END -->`,
    );

    mergeApplicationExtras([], path);
    expect(readFileSync(path, "utf-8")).toBe(WITH_MARKERS);
  });

  it("adds the markers to a manifest made before they existed", () => {
    const path = manifestFile(`<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="App">
    </application>
</manifest>
`);
    mergeApplicationExtras([maps], path, { mapsApiKey: "K" });
    const content = readFileSync(path, "utf-8");
    expect(content.indexOf("WEFTER-QUERIES-END")).toBeLessThan(content.indexOf("<application"));
    expect(content.indexOf("WEFTER-METADATA-START")).toBeGreaterThan(content.indexOf("<application"));
    expect(content.indexOf("WEFTER-METADATA-END")).toBeLessThan(content.indexOf("</application>"));
    expect(content).toContain('<package android:name="com.google.android.apps.maps" />');

    mergeApplicationExtras([maps], path, { mapsApiKey: "K" });
    expect(readFileSync(path, "utf-8")).toBe(content);
  });
});
