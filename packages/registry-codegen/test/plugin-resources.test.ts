import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  androidResourceIssues,
  collectAndroidResources,
  collectIosResources,
  copyAndroidPluginResources,
  copyIosPluginResources,
  findAndroidResourceClashes,
  findIosResourceClashes,
  injectAndroidResourceDirs,
  mergePrivacyManifests,
  privacyManifestIssues,
  unprefixedAndroidResources,
  unprefixedIosResources,
  writeMergedPrivacyManifest,
} from "../src/plugin-resources.js";
import { parsePlist, renderPlistDocument } from "../src/plist.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wefter-resources-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Writes `files` (path → content) under `dir`. */
function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** A plugin folder named `name` with `files` in it. */
function plugin(name: string, files: Record<string, string>): DiscoveredPlugin {
  const packageDir = join(root, "plugins", name);
  writeFiles(packageDir, files);
  return { packageDir, manifest: PluginManifestSchema.parse({ name, manifestVersion: 3 }) };
}

const STRINGS = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <!-- <string name="commented_out">x</string> -->
    <string name="push_channel_name">Alerts</string>
    <string-array name="push_levels"><item>a</item></string-array>
    <item type="id" name="push_view" />
    <color name="push_accent">#fff</color>
</resources>
`;

describe("Android resources", () => {
  it("collects one resource per type and name, across qualifiers and values files", () => {
    const push = plugin("push", {
      "resources/android/drawable-hdpi/push_ic_stat.png": "",
      "resources/android/drawable-xhdpi/push_ic_stat.png": "",
      "resources/android/drawable/push_bg.9.png": "",
      "resources/android/raw/push_sound.wav": "",
      "resources/android/values/strings.xml": STRINGS,
    });
    const keys = collectAndroidResources(join(push.packageDir, "resources/android")).map((r) => r.key);
    expect(new Set(keys)).toEqual(
      new Set([
        "drawable/push_ic_stat",
        "drawable/push_bg",
        "raw/push_sound",
        "string/push_channel_name",
        "array/push_levels",
        "id/push_view",
        "color/push_accent",
      ]),
    );
    expect(unprefixedAndroidResources(push)).toEqual([]);
  });

  it("names resources without the plugin's prefix", () => {
    const push = plugin("push", {
      "resources/android/drawable/ic_stat.png": "",
      "resources/android/raw/push_x.wav": "",
    });
    expect(unprefixedAndroidResources(push)).toEqual(["drawable/ic_stat"]);
  });

  it("reports folders and file names the Android build would reject", () => {
    const bad = plugin("bad", {
      "resources/android/images/a.png": "",
      "resources/android/drawable/Bad-Name.png": "",
      "resources/android/loose.txt": "",
      "resources/android/values-fr/strings.xml": STRINGS,
    });
    const issues = androidResourceIssues(bad.packageDir);
    expect(issues).toHaveLength(3);
    expect(issues.join("\n")).toMatch(/images\/ is not an Android resource folder/);
    expect(issues.join("\n")).toMatch(/drawable\/Bad-Name.png/);
    expect(issues.join("\n")).toMatch(/loose.txt must be inside a resource folder/);
  });

  it("finds resources two plugins, or a plugin and the shell, both provide", () => {
    const a = plugin("a", { "resources/android/drawable/ic_stat.png": "", "resources/android/values/s.xml": STRINGS });
    const b = plugin("b", { "resources/android/drawable-hdpi/ic_stat.png": "" });
    const c = plugin("c", {
      "resources/android/values/strings.xml": '<resources><string name="app_name">x</string></resources>',
    });
    const shellRes = join(root, "shell-res");
    writeFiles(shellRes, { "values/strings.xml": '<resources><string name="app_name">App</string></resources>' });

    const clashes = findAndroidResourceClashes([a, b, c], shellRes);
    expect(clashes).toHaveLength(2);
    expect(clashes.join("\n")).toMatch(/"string\/app_name" is provided by the Wefter shell and "c"/);
    expect(clashes.join("\n")).toMatch(/"drawable\/ic_stat" is provided by "a" and "b"/);
    expect(findAndroidResourceClashes([a])).toEqual([]);
  });

  it("copies each plugin's resources to its own folder and lists them in build.gradle.kts", () => {
    const push = plugin("push", { "resources/android/raw/push_sound.wav": "RIFF" });
    const plain = plugin("plain", { "android/Plain.kt": "" });
    const appModule = join(root, "app");
    const dest = join(appModule, "src/main/res-plugins");
    writeFiles(dest, { "old/raw/stale.wav": "" });

    const dirs = copyAndroidPluginResources([push, plain], dest, appModule);
    expect(dirs).toEqual(["src/main/res-plugins/push"]);
    expect(readFileSync(join(dest, "push/raw/push_sound.wav"), "utf-8")).toBe("RIFF");
    expect(existsSync(join(dest, "old"))).toBe(false);

    const gradle = join(appModule, "build.gradle.kts");
    writeFileSync(gradle, "android {\n    // WEFTER-PLUGIN-RES-START\n    // WEFTER-PLUGIN-RES-END\n}\n");
    injectAndroidResourceDirs(gradle, dirs);
    expect(readFileSync(gradle, "utf-8")).toBe(
      'android {\n    // WEFTER-PLUGIN-RES-START\n    sourceSets.getByName("main").res.srcDirs("src/main/res-plugins/push")\n    // WEFTER-PLUGIN-RES-END\n}\n',
    );
    injectAndroidResourceDirs(gradle, []);
    expect(readFileSync(gradle, "utf-8")).toBe(
      "android {\n    // WEFTER-PLUGIN-RES-START\n    // WEFTER-PLUGIN-RES-END\n}\n",
    );
  });

  it("adds the Gradle markers to a build file made before they existed", () => {
    const gradle = join(root, "build.gradle.kts");
    writeFileSync(gradle, 'android {\n    namespace = "x"\n}\n');
    injectAndroidResourceDirs(gradle, ["src/main/res-plugins/a"]);
    expect(readFileSync(gradle, "utf-8")).toBe(
      'android {\n    // WEFTER-PLUGIN-RES-START\n    sourceSets.getByName("main").res.srcDirs("src/main/res-plugins/a")\n    // WEFTER-PLUGIN-RES-END\n\n    namespace = "x"\n}\n',
    );
  });
});

const PRIVACY = (body: Record<string, unknown>) => renderPlistDocument(body as never);

describe("iOS resources", () => {
  it("collects what each resource puts in the app bundle", () => {
    const push = plugin("push", {
      "resources/ios/PushAssets.xcassets/Contents.json": "{}",
      "resources/ios/PushAssets.xcassets/PushIcon.imageset/Contents.json": "{}",
      "resources/ios/PushAssets.xcassets/Group/PushTint.colorset/Contents.json": "{}",
      "resources/ios/Sounds/push_chime.caf": "",
      "resources/ios/PushView.xib": "",
      "resources/ios/en.lproj/Push.strings": "",
      "resources/ios/PrivacyInfo.xcprivacy": PRIVACY({}),
    });
    expect(collectIosResources(join(push.packageDir, "resources/ios")).sort()).toEqual([
      "asset:PushIcon",
      "asset:PushTint",
      "file:PushView.nib",
      "file:en.lproj/Push.strings",
      "file:push_chime.caf",
    ]);
    expect(unprefixedIosResources(push)).toEqual([]);
  });

  it("finds resources two plugins, or a plugin and the shell, both provide", () => {
    const a = plugin("a", {
      "resources/ios/chime.caf": "",
      "resources/ios/A.xcassets/AppIcon.appiconset/Contents.json": "",
    });
    const b = plugin("b", { "resources/ios/Nested/chime.caf": "" });
    const appDir = join(root, "WefterBridge");
    writeFiles(appDir, {
      "Assets.xcassets/AppIcon.appiconset/Contents.json": "{}",
      "Resources/WefterMessages.json": "{}",
    });
    const clashes = findIosResourceClashes([a, b], appDir);
    expect(clashes).toHaveLength(2);
    expect(clashes.join("\n")).toMatch(/asset "AppIcon" is provided by the Wefter shell and "a"/);
    expect(clashes.join("\n")).toMatch(/resource file "chime.caf" is provided by "a" and "b"/);
    expect(unprefixedIosResources(b)).toEqual(["chime.caf"]);
  });

  it("copies resources without the privacy manifest, one folder per plugin", () => {
    const push = plugin("push", {
      "resources/ios/push_chime.caf": "CAF",
      "resources/ios/PrivacyInfo.xcprivacy": PRIVACY({}),
    });
    const privacyOnly = plugin("analytics", { "resources/ios/PrivacyInfo.xcprivacy": PRIVACY({}) });
    const dest = join(root, "Resources/Plugins");
    writeFiles(dest, { "old/stale.caf": "" });

    expect(copyIosPluginResources([push, privacyOnly], dest)).toEqual(["push"]);
    expect(readFileSync(join(dest, "push/push_chime.caf"), "utf-8")).toBe("CAF");
    expect(existsSync(join(dest, "push/PrivacyInfo.xcprivacy"))).toBe(false);
    expect(existsSync(join(dest, "analytics"))).toBe(false);
    expect(existsSync(join(dest, "old"))).toBe(false);
  });

  it("reports a privacy manifest that isn't a plist, or one in ios/", () => {
    const bad = plugin("bad", {
      "resources/ios/PrivacyInfo.xcprivacy": "not xml",
      "ios/Sub/PrivacyInfo.xcprivacy": "",
    });
    const issues = privacyManifestIssues(bad.packageDir);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatch(/resources\/ios\/PrivacyInfo.xcprivacy: Not a valid plist/);
    expect(issues[1]).toMatch(/ios\/ contains a PrivacyInfo.xcprivacy/);
  });
});

describe("mergePrivacyManifests", () => {
  const base = {
    NSPrivacyTracking: false,
    NSPrivacyTrackingDomains: [],
    NSPrivacyCollectedDataTypes: [],
    NSPrivacyAccessedAPITypes: [],
  };

  it("keeps the base unchanged with nothing to merge", () => {
    expect(mergePrivacyManifests(base, [])).toEqual(base);
  });

  it("combines tracking, domains, collected data and API reasons", () => {
    const merged = mergePrivacyManifests(base, [
      {
        source: "analytics",
        manifest: {
          NSPrivacyTracking: true,
          NSPrivacyTrackingDomains: ["t.example.com"],
          NSPrivacyCollectedDataTypes: [
            {
              NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeDeviceID",
              NSPrivacyCollectedDataTypeLinked: false,
              NSPrivacyCollectedDataTypeTracking: true,
              NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAnalytics"],
            },
          ],
          NSPrivacyAccessedAPITypes: [
            {
              NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
              NSPrivacyAccessedAPITypeReasons: ["CA92.1"],
            },
          ],
        },
      },
      {
        source: "storage",
        manifest: {
          NSPrivacyTrackingDomains: ["t.example.com", "u.example.com"],
          NSPrivacyCollectedDataTypes: [
            {
              NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeDeviceID",
              NSPrivacyCollectedDataTypeLinked: true,
              NSPrivacyCollectedDataTypeTracking: false,
              NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
            },
          ],
          NSPrivacyAccessedAPITypes: [
            {
              NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
              NSPrivacyAccessedAPITypeReasons: ["CA92.1", "1C8F.1"],
            },
            {
              NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",
              NSPrivacyAccessedAPITypeReasons: ["C617.1"],
            },
          ],
        },
      },
    ]);
    expect(merged).toEqual({
      NSPrivacyTracking: true,
      NSPrivacyTrackingDomains: ["t.example.com", "u.example.com"],
      NSPrivacyCollectedDataTypes: [
        {
          NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeDeviceID",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: true,
          NSPrivacyCollectedDataTypePurposes: [
            "NSPrivacyCollectedDataTypePurposeAnalytics",
            "NSPrivacyCollectedDataTypePurposeAppFunctionality",
          ],
        },
      ],
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
          NSPrivacyAccessedAPITypeReasons: ["CA92.1", "1C8F.1"],
        },
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",
          NSPrivacyAccessedAPITypeReasons: ["C617.1"],
        },
      ],
    });
  });

  it("writes the merged manifest into the app's file, and leaves it alone with no sources", () => {
    const appManifest = join(root, "PrivacyInfo.xcprivacy");
    writeFileSync(appManifest, PRIVACY(base));
    const original = readFileSync(appManifest, "utf-8");
    const none = plugin("none", { "resources/ios/x.caf": "" });
    expect(writeMergedPrivacyManifest([none], appManifest)).toEqual([]);
    expect(readFileSync(appManifest, "utf-8")).toBe(original);

    const storage = plugin("storage", {
      "resources/ios/PrivacyInfo.xcprivacy": PRIVACY({
        NSPrivacyAccessedAPITypes: [
          {
            NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
            NSPrivacyAccessedAPITypeReasons: ["CA92.1"],
          },
        ],
      }),
    });
    expect(
      writeMergedPrivacyManifest([storage], appManifest, [
        { source: "the app", manifest: { NSPrivacyTrackingDomains: ["app.example.com"] } },
      ]),
    ).toEqual(["storage", "the app"]);
    const written = parsePlist(readFileSync(appManifest, "utf-8"));
    expect(written.NSPrivacyAccessedAPITypes).toHaveLength(1);
    expect(written.NSPrivacyTrackingDomains).toEqual(["app.example.com"]);
    expect(readFileSync(appManifest, "utf-8")).toContain("Merged by `wefter sync`");
  });
});
