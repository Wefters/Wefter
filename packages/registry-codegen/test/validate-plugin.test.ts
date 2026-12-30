import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { validatePluginDirectory } from "../src/validate-plugin.js";

let pluginDir: string;

afterEach(() => {
  if (pluginDir) rmSync(pluginDir, { recursive: true, force: true });
});

function makePluginDir(): string {
  return mkdtempSync(join(tmpdir(), "wefter-validate-"));
}

const WELL_FORMED_KOTLIN = `
package dev.wefter.bridge

import org.json.JSONObject

class ScannerPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher) {
    @WefterMethod
    fun open(payload: JSONObject, callback: (Result<Any>) -> Unit) {
        resolve(callback)
    }
}
`;

const WELL_FORMED_KOTLIN_WITH_PERMISSION_HANDLING = `
package dev.wefter.bridge

import org.json.JSONObject

class ScannerPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher) {
    @WefterMethod
    fun open(payload: JSONObject, callback: (Result<Any>) -> Unit) {
        requestPermission(activity, "android.permission.CAMERA") { granted ->
            if (granted) {
                resolve(callback)
            } else {
                reject(callback, "PERMISSION_DENIED", "Camera permission not granted")
            }
        }
    }
}
`;

describe("validatePluginDirectory", () => {
  it("fails when there is no plugin.json at all", () => {
    pluginDir = makePluginDir();

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("No plugin.json found");
  });

  it("fails with the exact schema error when plugin.json is malformed", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ permissions: { android: "not-an-array" } }));

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("Invalid plugin.json");
  });

  it("fails when there is neither an android/ nor an ios/ directory", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner" }));

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("No android/ or ios/ directory found");
  });

  it("fails with the line number for a malformed @WefterMethod signature", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner" }));
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(
      join(pluginDir, "android", "ScannerPlugin.kt"),
      "\n@WefterMethod\nfun open(wrongParam: String) {\n}\n",
    );

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatch(/malformed @WefterMethod.*line 2/i);
  });

  it("fails with the consistency-audit message when plugin.json's methods don't match extracted source", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner", methods: ["open", "close"] }));
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("close");
  });

  it("passes for a genuinely well-formed plugin and returns its extraction", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner", methods: ["open"] }));
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.manifest?.name).toBe("scanner");
    expect(result.extraction?.methods.map((m) => m.name)).toEqual(["open"]);
    expect(result.iosExtraction).toBeUndefined();
  });

  it("fails when a manifestEntries class reference doesn't resolve to any class shipped in android/ source", () => {
    pluginDir = makePluginDir();
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        name: "scanner",
        methods: ["open"],
        android: {
          manifestEntries: [{ type: "activity", name: ".MissingActivity", exported: true, intentFilters: [] }],
        },
      }),
    );
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("MissingActivity");
  });

  it("passes when a manifestEntries class reference resolves to a class actually declared in android/ source", () => {
    pluginDir = makePluginDir();
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        name: "scanner",
        methods: ["open"],
        android: {
          manifestEntries: [{ type: "activity", name: ".AuthActivity", exported: true, intentFilters: [] }],
        },
      }),
    );
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), `${WELL_FORMED_KOTLIN}\nclass AuthActivity\n`);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(true);
  });

  it("rejects a malformed Gradle coordinate in nativeDependencies.android.gradle", () => {
    pluginDir = makePluginDir();
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        name: "scanner",
        methods: ["open"],
        nativeDependencies: { android: { gradle: ["not-a-valid-coordinate"] } },
      }),
    );
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("not-a-valid-coordinate");
  });

  it("accepts multiple well-formed Gradle coordinates in nativeDependencies.android.gradle", () => {
    pluginDir = makePluginDir();
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        name: "scanner",
        methods: ["open"],
        nativeDependencies: {
          android: { gradle: ["androidx.camera:camera-core:1.3.0", "com.google.mlkit:barcode-scanning:17.3.0"] },
        },
      }),
    );
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(true);
  });

  it("fails when plugin.json declares android.manifestEntries but ships no android/ directory", () => {
    pluginDir = makePluginDir();
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        name: "scanner",
        android: {
          manifestEntries: [{ type: "activity", name: ".AuthActivity", exported: true, intentFilters: [] }],
        },
      }),
    );
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(join(pluginDir, "ios", "ScannerPlugin.swift"), WELL_FORMED_SWIFT);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("manifestEntries");
  });

  it("fails when plugin.json declares an Android permission but no method rejects with PERMISSION_DENIED", () => {
    pluginDir = makePluginDir();
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({ name: "scanner", methods: ["open"], permissions: { android: ["android.permission.CAMERA"] } }),
    );
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("PERMISSION_DENIED");
  });

  it("passes when the declared Android permission's denial path rejects with PERMISSION_DENIED", () => {
    pluginDir = makePluginDir();
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({ name: "scanner", methods: ["open"], permissions: { android: ["android.permission.CAMERA"] } }),
    );
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN_WITH_PERMISSION_HANDLING);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });
});

const WELL_FORMED_SWIFT = `
import Foundation

final class ScannerPlugin: WefterPlugin {
    // @WefterMethod
    func open(payload: [String: Any], callback: @escaping (Result<Any, Error>) -> Void) throws {
        resolve(callback)
    }
}
`;

describe("validatePluginDirectory — iOS", () => {
  it("passes for an iOS-only plugin (no android/ directory at all)", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner", methods: ["open"] }));
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(join(pluginDir, "ios", "ScannerPlugin.swift"), WELL_FORMED_SWIFT);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(true);
    expect(result.extraction).toBeUndefined();
    expect(result.iosExtraction?.methods.map((m) => m.name)).toEqual(["open"]);
  });

  it("fails with the line number for a malformed @WefterMethod signature in ios/", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner" }));
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(
      join(pluginDir, "ios", "ScannerPlugin.swift"),
      "\n// @WefterMethod\nfunc open(wrongParam: String) {\n}\n",
    );

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatch(/malformed @WefterMethod.*line 2.*\(ios\/\)/i);
  });

  it("fails with the consistency-audit message when plugin.json's methods don't match ios/ source", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner", methods: ["open", "close"] }));
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(join(pluginDir, "ios", "ScannerPlugin.swift"), WELL_FORMED_SWIFT);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("close");
  });

  it("passes and returns BOTH extractions for a plugin shipping both platforms consistently", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner", methods: ["open"] }));
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(join(pluginDir, "ios", "ScannerPlugin.swift"), WELL_FORMED_SWIFT);

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(true);
    expect(result.extraction?.methods.map((m) => m.name)).toEqual(["open"]);
    expect(result.iosExtraction?.methods.map((m) => m.name)).toEqual(["open"]);
  });

  it("fails when android/ is consistent but ios/ is not — each platform is audited independently", () => {
    pluginDir = makePluginDir();
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner", methods: ["open"] }));
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(
      join(pluginDir, "ios", "ScannerPlugin.swift"),
      "import Foundation\nfinal class ScannerPlugin: WefterPlugin {}\n",
    );

    const result = validatePluginDirectory(pluginDir);

    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("open");
  });
});

describe("validatePluginDirectory: compatibility and packaging", () => {
  /** A valid Android-only scanner plugin with extra plugin.json fields and an optional package.json. */
  function scannerPlugin(fields: Record<string, unknown>, packageJson?: Record<string, unknown>): string {
    pluginDir = makePluginDir();
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "ScannerPlugin.kt"), WELL_FORMED_KOTLIN);
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "scanner", methods: ["open"], ...fields }));
    writeFileSync(join(pluginDir, "package.json"), JSON.stringify({ name: "@wefterjs/scanner", ...packageJson }));
    return pluginDir;
  }

  it("passes a plugin with a range, a known manifest version and matching platforms, without packaging warnings", () => {
    const result = validatePluginDirectory(
      scannerPlugin(
        { manifestVersion: 1, wefter: ">=1.0 <2", platforms: ["android"] },
        { peerDependencies: { "@wefterjs/core": "^1.0.0" } },
      ),
    );
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("fails a manifest version newer than this CLI understands", () => {
    const result = validatePluginDirectory(scannerPlugin({ manifestVersion: 99 }));
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("needs a newer Wefter CLI");
  });

  it("fails an invalid wefter range", () => {
    const result = validatePluginDirectory(scannerPlugin({ wefter: "latest please" }));
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain('invalid "wefter" range');
  });

  it("fails a listed platform with no source folder", () => {
    const result = validatePluginDirectory(scannerPlugin({ platforms: ["android", "ios"] }));
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual(['plugin.json lists "ios" in "platforms" but this plugin ships no ios/ directory.']);
  });

  it("warns about a missing range, unknown keys and @wefterjs/core as a regular dependency", () => {
    const result = validatePluginDirectory(
      scannerPlugin({ evnets: [] }, { dependencies: { "@wefterjs/core": "^1.0.0" } }),
    );
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([
      'plugin.json key "evnets" is not known to this Wefter CLI and is ignored (did you mean "events"?).',
      expect.stringContaining('plugin.json has no "wefter" range'),
      expect.stringContaining('package.json lists @wefterjs/core under "dependencies"'),
    ]);
  });

  it("warns that a source folder left out of platforms is ignored", () => {
    const dir = scannerPlugin({ wefter: "^1.0.0", platforms: ["android"] });
    mkdirSync(join(dir, "ios"));
    expect(validatePluginDirectory(dir).warnings).toEqual([
      'ios/ is ignored: "platforms" in plugin.json doesn\'t list "ios".',
    ]);
  });

  it("warns about top-level types without the plugin's prefix", () => {
    const dir = scannerPlugin({ wefter: "^1.0.0" });
    writeFileSync(join(dir, "android", "Utils.kt"), "package dev.wefter.bridge\n\nobject Utils\n");
    const [warning] = validatePluginDirectory(dir).warnings ?? [];
    expect(warning).toContain('android/ declares top-level type "Utils" without the "Scanner" prefix');
    expect(warning).toContain('"ScannerUtils"');
  });
});

describe("validatePluginDirectory: entitlements and new component types", () => {
  const SWIFT = `import Foundation\n\nfinal class PushPlugin: WefterPlugin {\n}\n`;
  const KOTLIN = `package dev.wefter.bridge\n\nclass PushPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher)\nclass PushMessagingService\nclass PushBootReceiver\n`;

  /** A push plugin with both platforms and extra plugin.json fields. */
  function pushPlugin(fields: Record<string, unknown>, folders: string[] = ["android", "ios"]): string {
    pluginDir = makePluginDir();
    if (folders.includes("android")) {
      mkdirSync(join(pluginDir, "android"));
      writeFileSync(join(pluginDir, "android", "PushPlugin.kt"), KOTLIN);
    }
    if (folders.includes("ios")) {
      mkdirSync(join(pluginDir, "ios"));
      writeFileSync(join(pluginDir, "ios", "PushPlugin.swift"), SWIFT);
    }
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "push", wefter: "^1.0.0", ...fields }));
    if (!existsSync(join(pluginDir, "package.json"))) {
      writeFileSync(join(pluginDir, "package.json"), JSON.stringify({ name: "@wefterjs/push" }));
    }
    return pluginDir;
  }

  it("passes entitlements and a service with manifestVersion 2", () => {
    const result = validatePluginDirectory(
      pushPlugin({
        manifestVersion: 2,
        ios: { entitlements: { "aps-environment": "development" } },
        android: {
          manifestEntries: [
            {
              type: "service",
              name: ".PushMessagingService",
              intentFilters: [{ action: "com.google.firebase.MESSAGING_EVENT" }],
            },
          ],
        },
      }),
    );
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("fails entitlements or a service declared with manifestVersion 1", () => {
    const result = validatePluginDirectory(
      pushPlugin({
        ios: { entitlements: { "aps-environment": "development" } },
        android: { manifestEntries: [{ type: "service", name: ".PushMessagingService" }] },
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain(
      'uses ios.entitlements, a "service" manifest entry, which need "manifestVersion": 2',
    );
  });

  it("rejects an entitlement value that isn't a string, boolean or list of strings", () => {
    const result = validatePluginDirectory(
      pushPlugin({ manifestVersion: 2, ios: { entitlements: { "aps-environment": 1 } } }),
    );
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("Invalid plugin.json");
  });

  it("rejects an entitlement key with characters entitlements never have", () => {
    const result = validatePluginDirectory(
      pushPlugin({ manifestVersion: 2, ios: { entitlements: { "aps environment": "x" } } }),
    );
    expect(result.valid).toBe(false);
  });

  it("fails entitlements on a plugin without iOS source", () => {
    const result = validatePluginDirectory(
      pushPlugin({ manifestVersion: 2, ios: { entitlements: { "aps-environment": "development" } } }, ["android"]),
    );
    expect(result.issues).toEqual(['plugin.json declares "ios.entitlements" but this plugin ships no ios/ directory.']);
  });

  it("fails a service whose class isn't in the android/ source", () => {
    const result = validatePluginDirectory(
      pushPlugin({ manifestVersion: 2, android: { manifestEntries: [{ type: "service", name: ".MissingService" }] } }),
    );
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain('no "class MissingService"');
  });

  it("doesn't look for a provider's library class in the plugin's source", () => {
    const result = validatePluginDirectory(
      pushPlugin({
        manifestVersion: 2,
        android: {
          manifestEntries: [
            { type: "provider", name: "androidx.core.content.FileProvider", authorities: "${applicationId}.push" },
          ],
        },
      }),
    );
    expect(result.issues).toEqual([]);
  });

  it("warns about permissions a foreground service and a boot receiver need", () => {
    const result = validatePluginDirectory(
      pushPlugin({
        manifestVersion: 2,
        permissions: { android: ["android.permission.FOREGROUND_SERVICE"] },
        android: {
          manifestEntries: [
            { type: "service", name: ".PushMessagingService", foregroundServiceType: "dataSync|shortService" },
            {
              type: "receiver",
              name: ".PushBootReceiver",
              intentFilters: [{ action: "android.intent.action.BOOT_COMPLETED" }],
            },
          ],
        },
      }),
    );
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([
      '".PushMessagingService" needs android.permission.FOREGROUND_SERVICE_DATA_SYNC, which "permissions.android" doesn\'t list.',
      '".PushBootReceiver" needs android.permission.RECEIVE_BOOT_COMPLETED, which "permissions.android" doesn\'t list.',
    ]);
  });
});

describe("validatePluginDirectory: Info.plist keys, meta-data, queries and resources", () => {
  const SWIFT = `import Foundation\n\nfinal class PushPlugin: WefterPlugin {\n}\n`;
  const KOTLIN = `package dev.wefter.bridge\n\nclass PushPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher)\n`;
  const PRIVACY = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>NSPrivacyTracking</key>\n\t<false/>\n</dict>\n</plist>\n`;

  /** A push plugin with both platforms, extra plugin.json fields and extra files. */
  function pushPlugin(
    fields: Record<string, unknown>,
    files: Record<string, string> = {},
    folders = ["android", "ios"],
  ): string {
    pluginDir = makePluginDir();
    if (folders.includes("android")) {
      mkdirSync(join(pluginDir, "android"));
      writeFileSync(join(pluginDir, "android", "PushPlugin.kt"), KOTLIN);
    }
    if (folders.includes("ios")) {
      mkdirSync(join(pluginDir, "ios"));
      writeFileSync(join(pluginDir, "ios", "PushPlugin.swift"), SWIFT);
    }
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(pluginDir, path, ".."), { recursive: true });
      writeFileSync(join(pluginDir, path), content);
    }
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name: "push", wefter: "^1.0.0", ...fields }));
    if (!existsSync(join(pluginDir, "package.json"))) {
      writeFileSync(join(pluginDir, "package.json"), JSON.stringify({ name: "@wefterjs/push" }));
    }
    return pluginDir;
  }

  const ALL_FIELDS = {
    ios: { infoPlist: { UIBackgroundModes: ["remote-notification"] } },
    android: {
      metaData: [
        { name: "com.google.firebase.messaging.default_notification_icon", resource: "@drawable/push_ic_stat" },
      ],
      queries: { packages: ["com.example.wallet"] },
    },
  };
  const RESOURCES = {
    "resources/android/drawable/push_ic_stat.xml": "<vector />",
    "resources/ios/push_chime.caf": "",
    "resources/ios/PrivacyInfo.xcprivacy": PRIVACY,
  };

  it("passes the new fields and resources with manifestVersion 3, without warnings", () => {
    const result = validatePluginDirectory(pushPlugin({ manifestVersion: 3, ...ALL_FIELDS }, RESOURCES));
    expect(result.issues).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("fails the new fields and resources with an older manifestVersion", () => {
    const result = validatePluginDirectory(pushPlugin({ manifestVersion: 2, ...ALL_FIELDS }, RESOURCES));
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain(
      'uses ios.infoPlist, android.metaData, android.queries, resources/android/, resources/ios/, which need "manifestVersion": 3',
    );
  });

  it("fails fields for a platform the plugin doesn't ship", () => {
    const result = validatePluginDirectory(pushPlugin({ manifestVersion: 3, ...ALL_FIELDS }, {}, ["android"]));
    expect(result.issues).toEqual(['plugin.json declares "ios.infoPlist" but this plugin ships no ios/ directory.']);
  });

  it("fails resource folders the Android build would reject and a privacy manifest in ios/", () => {
    const result = validatePluginDirectory(
      pushPlugin(
        { manifestVersion: 3 },
        { "resources/android/images/push.png": "", "ios/PrivacyInfo.xcprivacy": PRIVACY },
      ),
    );
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual([
      expect.stringContaining("resources/android/images/ is not an Android resource folder"),
      expect.stringContaining("ios/ contains a PrivacyInfo.xcprivacy"),
    ]);
  });

  it("warns about unprefixed resources, ignored resources and folders package.json files leaves out", () => {
    const dir = pushPlugin(
      { manifestVersion: 3, platforms: ["android"] },
      { "resources/android/raw/chime.wav": "", "resources/ios/push_chime.caf": "" },
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "@wefterjs/push", files: ["dist", "android/", "plugin.json"] }),
    );
    expect(validatePluginDirectory(dir).warnings).toEqual([
      'ios/ is ignored: "platforms" in plugin.json doesn\'t list "ios".',
      "resources/ios/ is ignored: the plugin doesn't support ios.",
      expect.stringContaining('package.json "files" leaves out ios/, resources/'),
      expect.stringContaining("Resource \"raw/chime\" doesn't start with the plugin's name"),
    ]);
  });
});

describe("validatePluginDirectory: platforms, binaries and repositories", () => {
  const KOTLIN = `package dev.wefter.bridge\n\nclass PayPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher)\n`;
  const SWIFT = `import Foundation\n\nfinal class PayPlugin: WefterPlugin {\n}\n`;

  /** A pay plugin with both platforms, extra nativeDependencies and extra files. */
  function payPlugin(
    nativeDependencies: Record<string, unknown>,
    files: Record<string, string> = {},
    manifestVersion = 4,
  ): string {
    pluginDir = makePluginDir();
    mkdirSync(join(pluginDir, "android"));
    writeFileSync(join(pluginDir, "android", "PayPlugin.kt"), KOTLIN);
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(join(pluginDir, "ios", "PayPlugin.swift"), SWIFT);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(pluginDir, path, ".."), { recursive: true });
      writeFileSync(join(pluginDir, path), content);
    }
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({ name: "pay", wefter: "^1.0.0", manifestVersion, nativeDependencies }),
    );
    if (!existsSync(join(pluginDir, "package.json"))) {
      writeFileSync(join(pluginDir, "package.json"), JSON.stringify({ name: "@wefterjs/pay" }));
    }
    return pluginDir;
  }

  const ALL = {
    android: {
      gradle: [{ platform: "com.google.firebase:firebase-bom:35.1.0" }, "com.google.firebase:firebase-messaging"],
      aars: ["libs/pay-sdk.aar"],
      repositories: [{ url: "https://jitpack.io" }],
    },
    ios: { xcframeworks: ["libs/PaySDK.xcframework"] },
  };
  const FILES = { "libs/pay-sdk.aar": "AAR", "libs/PaySDK.xcframework/Info.plist": "<plist/>" };

  it("passes platforms, binaries and repositories with manifestVersion 4, without warnings", () => {
    const result = validatePluginDirectory(payPlugin(ALL, FILES));
    expect(result.issues).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("fails them with an older manifestVersion", () => {
    const result = validatePluginDirectory(payPlugin(ALL, FILES, 3));
    expect(result.issues[0]).toContain(
      'uses a Gradle platform (BoM), nativeDependencies.android.aars, nativeDependencies.android.repositories, nativeDependencies.ios.xcframeworks, which need "manifestVersion": 4',
    );
  });

  it("fails a missing binary and a malformed platform", () => {
    const result = validatePluginDirectory(
      payPlugin({ android: { gradle: [{ platform: "com.example:bom" }], aars: ["libs/missing.aar"] } }),
    );
    expect(result.issues).toEqual([
      expect.stringContaining('Malformed Gradle platform "com.example:bom"'),
      expect.stringContaining('"libs/missing.aar" doesn\'t exist'),
    ]);
  });

  it("warns about a versionless library without a platform, and binaries package.json files leaves out", () => {
    const dir = payPlugin({ android: { gradle: ["com.example:sdk"], aars: ["libs/pay-sdk.aar"] } }, FILES);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "@wefterjs/pay", files: ["dist", "android", "ios", "plugin.json"] }),
    );
    expect(validatePluginDirectory(dir).warnings).toEqual([
      expect.stringContaining('package.json "files" leaves out libs/'),
      expect.stringContaining('"com.example:sdk" has no version'),
    ]);
  });
});

describe("validatePluginDirectory: bridge names", () => {
  function namedPlugin(name: string, packageName?: string): string {
    const dir = makePluginDir();
    const className = name
      .split("-")
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join("");
    mkdirSync(join(dir, "android"));
    writeFileSync(join(dir, "android", `${className}Plugin.kt`), `class ${className}Plugin\n`);
    writeFileSync(join(dir, "plugin.json"), JSON.stringify({ name, wefter: "^1.0.0" }));
    if (packageName) writeFileSync(join(dir, "package.json"), JSON.stringify({ name: packageName }));
    return dir;
  }
  const nameWarnings = (dir: string) =>
    (validatePluginDirectory(dir).warnings ?? []).filter((w) => w.startsWith('plugin.json "name"'));

  it("warns a third-party plugin using an official plugin's name or an unprefixed one", () => {
    expect(nameWarnings(namedPlugin("storage", "acme-storage"))[0]).toContain(
      'the bridge name of the official @wefterjs plugin, so an app can\'t use both. Prefix it with your organisation or product, such as "acme-storage"',
    );
    expect(nameWarnings(namedPlugin("payments"))[0]).toContain('"payments" has no prefix');
  });

  it("warns a third-party package without the wefter-plugin keyword", () => {
    const keyword = (dir: string) =>
      (validatePluginDirectory(dir).warnings ?? []).filter((w) => w.includes('"wefter-plugin" keyword'));
    expect(keyword(namedPlugin("acme-storage", "acme-storage"))).toHaveLength(1);
    expect(keyword(namedPlugin("storage", "@wefterjs/storage"))).toEqual([]);
  });

  it("accepts prefixed names, and unprefixed names in @wefterjs packages", () => {
    expect(nameWarnings(namedPlugin("acme-storage", "acme-storage"))).toEqual([]);
    expect(nameWarnings(namedPlugin("storage", "@wefterjs/storage"))).toEqual([]);
  });
});
