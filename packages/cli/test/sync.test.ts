import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { sync } from "../src/commands/sync.js";
import { eject } from "../src/commands/eject.js";
import { wefterRangeFor } from "../src/commands/create-plugin.js";
import { CLI_VERSION } from "../src/internal/version.js";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");
const brokenProjectFixtureDir = join(fixturesDir, "broken-project");
const fixtureTestProjectDir = join(fixturesDir, "test-project");

let projectDir: string;
let generatedFile: string;
let pluginSourceDir: string;
let buildGradlePath: string;
let manifestPath: string;
let webAssetsDir: string;
let proguardRulesPath: string;

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "wefter-sync-"));
  cpSync(join(fixtureTestProjectDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
  cpSync(join(fixtureTestProjectDir, "wefter.config.json"), join(projectDir, "wefter.config.json"));
  cpSync(join(fixtureTestProjectDir, "web"), join(projectDir, "web"), { recursive: true });

  const appDir = join(projectDir, ".wefter/native/android/app");

  generatedFile = join(appDir, "src/main/java/com/example/app/GeneratedRegistry.kt");
  pluginSourceDir = join(appDir, "src/main/java/com/example/app/plugins");
  buildGradlePath = join(appDir, "build.gradle.kts");
  manifestPath = join(appDir, "src/main/AndroidManifest.xml");
  webAssetsDir = join(appDir, "src/main/assets/www");
  proguardRulesPath = join(appDir, "proguard-rules.pro");
});

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
});

describe("sync", () => {
  it("discovers both fixture plugins, sorted, and writes the generated registry to disk", async () => {
    const result = await sync(projectDir);

    expect(result.plugins).toEqual(["device-info", "ping-test"]);
    expect(result.outFile).toBe(generatedFile);
    expect(existsSync(generatedFile)).toBe(true);

    const contents = readFileSync(generatedFile, "utf-8");
    expect(contents).toContain('dispatcher.register("device-info", DeviceInfoPlugin())');
    expect(contents).toContain('dispatcher.register("ping-test", PingTestPlugin())');
  });

  it("weaves native source: copies both plugins' .kt files into the plugin source dir", async () => {
    await sync(projectDir);

    expect(readdirSync(pluginSourceDir).sort()).toEqual(["DeviceInfoPlugin.kt", "PingTestPlugin.kt"]);
  });

  it("merges the gradle dependency declared by ping-test into the marker block", async () => {
    const result = await sync(projectDir);

    expect(result.gradleDepsAdded).toEqual(["com.example:ping-lib:1.0.0"]);
    const gradle = readFileSync(buildGradlePath, "utf-8");
    expect(gradle).toContain('implementation("com.example:ping-lib:1.0.0")');
  });

  it("merges the permission declared by device-info into the marker block", async () => {
    const result = await sync(projectDir);

    expect(result.permissionsAdded).toEqual(["android.permission.INTERNET"]);
    const manifest = readFileSync(manifestPath, "utf-8");
    expect(manifest).toContain('<uses-permission android:name="android.permission.INTERNET" />');
  });

  it("merges the proguard rule declared by ping-test into proguard-rules.pro", async () => {
    const result = await sync(projectDir);

    expect(result.proguardRulesAdded).toEqual(["-keep class com.example.pinglib.** { *; }"]);
    const proguard = readFileSync(proguardRulesPath, "utf-8");
    expect(proguard).toContain("-keep class com.example.pinglib.** { *; }");
  });

  it("injects applicationId/appName for every configured environment", async () => {
    const result = await sync(projectDir);

    expect(result.environments.sort()).toEqual(["development", "production"]);
    const gradle = readFileSync(buildGradlePath, "utf-8");
    expect(gradle).toContain('applicationId = "com.example.app.dev"');
    expect(gradle).toContain('applicationId = "com.example.app"');
    expect(gradle).toContain('resValue("string", "app_name", "Example (Dev)")');
  });

  it("copies web assets from the configured webDir into the android assets folder", async () => {
    const result = await sync(projectDir);

    expect(result.webAssetsDir).toBe(webAssetsDir);
    expect(readFileSync(join(webAssetsDir, "index.html"), "utf-8")).toContain("Test project");
    expect(readFileSync(join(webAssetsDir, "main.js"), "utf-8")).toContain("test project web asset");
  });

  it("is idempotent — running twice with no plugin changes produces byte-identical registry output", async () => {
    await sync(projectDir);
    const first = readFileSync(generatedFile, "utf-8");

    await sync(projectDir);
    const second = readFileSync(generatedFile, "utf-8");

    expect(second).toBe(first);
  });

  it("removes a plugin's woven source and merged deps when it's no longer installed", async () => {
    await sync(projectDir);
    expect(readdirSync(pluginSourceDir).sort()).toEqual(["DeviceInfoPlugin.kt", "PingTestPlugin.kt"]);

    rmSync(join(projectDir, "plugins/ping-test"), { recursive: true, force: true });
    const result = await sync(projectDir);

    expect(result.plugins).toEqual(["device-info"]);
    expect(readdirSync(pluginSourceDir)).toEqual(["DeviceInfoPlugin.kt"]);
    expect(result.gradleDepsAdded).toEqual([]);
    const gradle = readFileSync(buildGradlePath, "utf-8");
    expect(gradle).not.toContain("ping-lib");
    const registry = readFileSync(generatedFile, "utf-8");
    expect(registry).not.toContain("PingTestPlugin");
  });

  it("throws with the offending package name when a plugin manifest is invalid, and never touches the checked-in fixture", async () => {
    const brokenDir = mkdtempSync(join(tmpdir(), "wefter-broken-"));
    cpSync(join(brokenProjectFixtureDir, "plugins"), join(brokenDir, "node_modules"), { recursive: true });
    writeFileSync(
      join(brokenDir, "wefter.config.json"),
      JSON.stringify({
        environments: { production: { appId: "com.example.app", appName: "Example" } },
        plugins: ["bad-plugin"],
      }),
    );

    try {
      await expect(sync(brokenDir)).rejects.toThrow(/bad-plugin/);
      expect(existsSync(join(brokenProjectFixtureDir, ".wefter"))).toBe(false);
    } finally {
      rmSync(brokenDir, { recursive: true, force: true });
    }
  });

  it("preserves app/build and .gradle across a re-sync — Gradle output for another flavor isn't wiped out", async () => {
    await sync(projectDir);

    const appDir = join(projectDir, ".wefter/native/android/app");
    const staleApk = join(appDir, "build/outputs/apk/production/debug/app-production-debug.apk");
    const gradleCache = join(projectDir, ".wefter/native/android/.gradle/cache-marker");
    mkdirSync(dirname(staleApk), { recursive: true });
    writeFileSync(staleApk, "fake apk bytes");
    mkdirSync(dirname(gradleCache), { recursive: true });
    writeFileSync(gradleCache, "fake gradle cache");

    await sync(projectDir);

    expect(existsSync(staleApk)).toBe(true);
    expect(existsSync(gradleCache)).toBe(true);
    expect(existsSync(generatedFile)).toBe(true);
  });

  it("recovers cleanly on the next run after a failed sync — no manual cleanup needed", async () => {
    writeFileSync(join(projectDir, "plugins/device-info/plugin.json"), "{ invalid");

    await expect(sync(projectDir)).rejects.toThrow();

    writeFileSync(
      join(projectDir, "plugins/device-info/plugin.json"),
      JSON.stringify({ name: "device-info", permissions: { android: ["android.permission.INTERNET"] } }),
    );
    const result = await sync(projectDir);

    expect(result.plugins).toEqual(["device-info", "ping-test"]);
  });
});

describe("sync — plugin registry", () => {
  it("uses exactly the registered list from wefter.config.json, not everything installed", async () => {
    const rawConfig = JSON.parse(readFileSync(join(projectDir, "wefter.config.json"), "utf-8"));
    writeFileSync(
      join(projectDir, "wefter.config.json"),
      JSON.stringify({ ...rawConfig, plugins: ["device-info"] }, null, 2),
    );

    const result = await sync(projectDir);

    expect(result.plugins).toEqual(["device-info"]);
    expect(readdirSync(pluginSourceDir)).toEqual(["DeviceInfoPlugin.kt"]);
  });

  it("ignores a plugin sitting in node_modules that isn't declared in wefter.config.json", async () => {
    const rawConfig = JSON.parse(readFileSync(join(projectDir, "wefter.config.json"), "utf-8"));
    writeFileSync(
      join(projectDir, "wefter.config.json"),
      JSON.stringify({ ...rawConfig, plugins: ["device-info"] }, null, 2),
    );

    const result = await sync(projectDir);

    expect(result.plugins).toEqual(["device-info"]);
  });

  it("surfaces a declared plugin that's no longer installed instead of silently building without it", async () => {
    const rawConfig = JSON.parse(readFileSync(join(projectDir, "wefter.config.json"), "utf-8"));
    writeFileSync(
      join(projectDir, "wefter.config.json"),
      JSON.stringify({ ...rawConfig, plugins: ["device-info", "removed-plugin"] }, null, 2),
    );

    const result = await sync(projectDir);

    expect(result.plugins).toEqual(["device-info"]);
    expect(result.unresolvedRegisteredPlugins).toEqual(["removed-plugin"]);
  });

  it("never writes to the plugins field of wefter.config.json — declaration is the developer's alone", async () => {
    const before = JSON.parse(readFileSync(join(projectDir, "wefter.config.json"), "utf-8")).plugins;

    await sync(projectDir);

    const after = JSON.parse(readFileSync(join(projectDir, "wefter.config.json"), "utf-8")).plugins;
    expect(after).toEqual(before);
  });
});

describe("sync — permission audit", () => {
  it("throws when a plugin's Kotlin source uses a sensitive API without declaring the matching permission", async () => {
    writeFileSync(
      join(projectDir, "plugins/device-info/android/Extra.kt"),
      "package dev.wefter.bridge\n\nimport androidx.camera.core.CameraX\n\nclass Extra\n",
    );

    await expect(sync(projectDir)).rejects.toThrow(/CameraX.*android\.permission\.CAMERA/s);
  });
});

describe("sync — @WefterMethod extraction and consistency audit", () => {
  it("generates a Dispatch wrapper and registers it when a plugin uses @WefterMethod", async () => {
    writeFileSync(
      join(projectDir, "plugins/device-info/android/DeviceInfoPlugin.kt"),
      [
        "package dev.wefter.bridge",
        "",
        "import org.json.JSONObject",
        "",
        "class DeviceInfoPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher) {",
        "    @WefterMethod",
        "    fun getInfo(payload: JSONObject, callback: (Result<Any>) -> Unit) {",
        "        resolve(callback)",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    await sync(projectDir);

    const generated = readFileSync(generatedFile, "utf-8");
    expect(generated).toContain("class DeviceInfoPluginDispatch(private val plugin: DeviceInfoPlugin) : NativeModule");
    expect(generated).toContain("val deviceInfoPlugin = DeviceInfoPlugin(context, dispatcher)");
    expect(generated).toContain("DeviceInfoPluginDispatch(deviceInfoPlugin)");
  });

  it("throws with the plugin name and line number for a malformed @WefterMethod signature", async () => {
    writeFileSync(
      join(projectDir, "plugins/device-info/android/DeviceInfoPlugin.kt"),
      [
        "package dev.wefter.bridge",
        "",
        "class DeviceInfoPlugin {",
        "    @WefterMethod",
        "    fun getInfo(wrongParam: String) {",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    await expect(sync(projectDir)).rejects.toThrow(/device-info.*malformed @WefterMethod.*line/is);
  });

  it("throws when plugin.json's declared methods don't match the extracted @WefterMethod set", async () => {
    writeFileSync(
      join(projectDir, "plugins/device-info/plugin.json"),
      JSON.stringify({ name: "device-info", methods: ["getInfo", "somethingElse"] }),
    );
    writeFileSync(
      join(projectDir, "plugins/device-info/android/DeviceInfoPlugin.kt"),
      [
        "package dev.wefter.bridge",
        "",
        "import org.json.JSONObject",
        "",
        "class DeviceInfoPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher) {",
        "    @WefterMethod",
        "    fun getInfo(payload: JSONObject, callback: (Result<Any>) -> Unit) {",
        "        resolve(callback)",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    await expect(sync(projectDir)).rejects.toThrow(/device-info.*somethingElse/s);
  });
});

describe("sync — manifest entries", () => {
  function declareAuthActivity(withScheme: boolean): void {
    writeFileSync(
      join(projectDir, "plugins/device-info/plugin.json"),
      JSON.stringify({
        name: "device-info",
        permissions: { android: ["android.permission.INTERNET"] },
        android: {
          manifestEntries: [
            {
              type: "activity",
              name: ".DeviceInfoAuthActivity",
              exported: true,
              intentFilters: withScheme
                ? [
                    {
                      action: "android.intent.action.VIEW",
                      categories: ["android.intent.category.DEFAULT", "android.intent.category.BROWSABLE"],
                      data: { scheme: "${appScheme}" },
                    },
                  ]
                : [],
            },
          ],
        },
      }),
    );
    writeFileSync(
      join(projectDir, "plugins/device-info/android/DeviceInfoPlugin.kt"),
      "package dev.wefter.bridge\n\nclass DeviceInfoPlugin\nclass DeviceInfoAuthActivity\n",
    );
  }

  it("weaves a declared activity with a resolved intent-filter into AndroidManifest.xml", async () => {
    declareAuthActivity(true);
    const rawConfig = JSON.parse(readFileSync(join(projectDir, "wefter.config.json"), "utf-8"));
    writeFileSync(
      join(projectDir, "wefter.config.json"),
      JSON.stringify({ ...rawConfig, pluginConfig: { appScheme: "myapp" } }),
    );

    const result = await sync(projectDir);

    expect(result.manifestEntriesAdded).toEqual([
      { pluginName: "device-info", type: "activity", name: ".DeviceInfoAuthActivity", exported: true },
    ]);
    const manifest = readFileSync(manifestPath, "utf-8");
    expect(manifest).toContain('android:name=".DeviceInfoAuthActivity"');
    expect(manifest).toContain('<data android:scheme="myapp" />');
  });

  it("fails sync with a clear error naming the missing pluginConfig key instead of silently omitting the entry", async () => {
    declareAuthActivity(true);

    await expect(sync(projectDir)).rejects.toThrow(/appScheme/);
  });
});

describe("sync — lockfile", () => {
  it("writes wefter.lock.json with an entry per synced plugin", async () => {
    await sync(projectDir);

    const lock = JSON.parse(readFileSync(join(projectDir, "wefter.lock.json"), "utf-8"));
    expect(Object.keys(lock.plugins).sort()).toEqual(["device-info", "ping-test"]);
    expect(lock.plugins["device-info"].integrity).toMatch(/^sha256-/);
  });

  it("blocks a re-sync when an installed plugin's version drifted from the lockfile, without --update-lock", async () => {
    await sync(projectDir);
    writeFileSync(
      join(projectDir, "plugins/device-info/package.json"),
      JSON.stringify({ name: "device-info", version: "9.9.9" }),
    );

    await expect(sync(projectDir)).rejects.toThrow(/drift/i);
  });

  it("accepts drifted versions and re-locks when --update-lock is passed", async () => {
    await sync(projectDir);
    writeFileSync(
      join(projectDir, "plugins/device-info/package.json"),
      JSON.stringify({ name: "device-info", version: "9.9.9" }),
    );

    const result = await sync(projectDir, { updateLock: true });
    expect(result.plugins).toContain("device-info");

    const lock = JSON.parse(readFileSync(join(projectDir, "wefter.lock.json"), "utf-8"));
    expect(lock.plugins["device-info"].resolved).toBe("9.9.9");
  });
});

describe("sync — freshness marker", () => {
  it("writes a .wefter/.sync-marker after a successful sync", async () => {
    await sync(projectDir);

    expect(existsSync(join(projectDir, ".wefter/.sync-marker"))).toBe(true);
  });
});

describe("sync — iOS", () => {
  let iosAppDir: string;

  beforeEach(() => {
    iosAppDir = join(projectDir, ".wefter/native/ios/WefterBridge");
  });

  it("recreates the iOS shell alongside the Android one — Xcode project and GeneratedRegistry.swift both exist", async () => {
    await sync(projectDir);

    expect(existsSync(join(projectDir, ".wefter/native/ios/WefterBridge.xcodeproj"))).toBe(true);
    expect(existsSync(join(iosAppDir, "GeneratedRegistry.swift"))).toBe(true);
  });

  it("copies the same web assets into the iOS www dir as the Android assets dir", async () => {
    const result = await sync(projectDir);

    expect(readFileSync(join(result.iosWebAssetsDir, "index.html"), "utf-8")).toContain("Test project");
    expect(readFileSync(join(result.iosWebAssetsDir, "main.js"), "utf-8")).toContain("test project web asset");
  });

  it("injects PRODUCT_BUNDLE_IDENTIFIER for every configured environment", async () => {
    await sync(projectDir);

    const devXcconfig = readFileSync(
      join(projectDir, ".wefter/native/ios/Config/Environment-development.xcconfig"),
      "utf-8",
    );
    const prodXcconfig = readFileSync(
      join(projectDir, ".wefter/native/ios/Config/Environment-production.xcconfig"),
      "utf-8",
    );
    expect(devXcconfig).toContain("PRODUCT_BUNDLE_IDENTIFIER = com.example.app.dev");
    expect(prodXcconfig).toContain("PRODUCT_BUNDLE_IDENTIFIER = com.example.app");
  });

  it("neither fixture plugin ships ios/ source, so nothing is woven and the registry stays empty of them", async () => {
    const result = await sync(projectDir);

    expect(result.iosPluginsWithNativeSource).toEqual([]);
    expect(readdirSync(join(iosAppDir, "Plugins"))).toEqual([]);
    const registry = readFileSync(join(iosAppDir, "GeneratedRegistry.swift"), "utf-8");
    expect(registry).not.toContain("DeviceInfoPlugin(dispatcher");
  });

  it("weaves a plugin's ios/ source when present and registers it in GeneratedRegistry.swift", async () => {
    mkdirSync(join(projectDir, "plugins/device-info/ios"), { recursive: true });
    writeFileSync(
      join(projectDir, "plugins/device-info/ios/DeviceInfoPlugin.swift"),
      [
        "import Foundation",
        "",
        "final class DeviceInfoPlugin: WefterPlugin {",
        "    // @WefterMethod",
        "    func getInfo(payload: [String: Any], callback: @escaping (Result<Any, Error>) -> Void) throws {",
        "        resolve(callback)",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    const result = await sync(projectDir);

    expect(result.iosPluginsWithNativeSource).toEqual(["device-info"]);
    expect(readdirSync(join(iosAppDir, "Plugins"))).toEqual(["DeviceInfoPlugin.swift"]);
    const registry = readFileSync(join(iosAppDir, "GeneratedRegistry.swift"), "utf-8");
    expect(registry).toContain("final class DeviceInfoPluginDispatch: NativeModule");
    expect(registry).toContain('case "getInfo":');
    expect(registry).toContain(
      "let deviceInfoPlugin = DeviceInfoPlugin(dispatcher: dispatcher, viewController: viewController)",
    );
  });

  it("removes a plugin's woven iOS source when it's no longer installed, same as the Android side", async () => {
    mkdirSync(join(projectDir, "plugins/device-info/ios"), { recursive: true });
    writeFileSync(
      join(projectDir, "plugins/device-info/ios/DeviceInfoPlugin.swift"),
      "import Foundation\nfinal class DeviceInfoPlugin: WefterPlugin {}\n",
    );
    await sync(projectDir);
    expect(readdirSync(join(iosAppDir, "Plugins"))).toEqual(["DeviceInfoPlugin.swift"]);

    rmSync(join(projectDir, "plugins/device-info/ios"), { recursive: true, force: true });
    const result = await sync(projectDir);

    expect(result.iosPluginsWithNativeSource).toEqual([]);
    expect(readdirSync(join(iosAppDir, "Plugins"))).toEqual([]);
  });

  it("is idempotent — running twice with no plugin changes produces byte-identical GeneratedRegistry.swift", async () => {
    await sync(projectDir);
    const first = readFileSync(join(iosAppDir, "GeneratedRegistry.swift"), "utf-8");

    await sync(projectDir);
    const second = readFileSync(join(iosAppDir, "GeneratedRegistry.swift"), "utf-8");

    expect(second).toBe(first);
  });

  it("preserves the iOS build/ derived-data dir across a re-sync, same as Android's app/build", async () => {
    await sync(projectDir);

    const staleBuildArtifact = join(projectDir, ".wefter/native/ios/build/Build/Products/marker.txt");
    mkdirSync(dirname(staleBuildArtifact), { recursive: true });
    writeFileSync(staleBuildArtifact, "fake derived data");

    await sync(projectDir);

    expect(existsSync(staleBuildArtifact)).toBe(true);
  });

  it("an Android-only plugin doesn't break iOS registry generation (the legacy-fallback bug this wiring had to avoid)", async () => {
    const result = await sync(projectDir);

    expect(result.plugins).toEqual(["device-info", "ping-test"]);
    const registry = readFileSync(join(iosAppDir, "GeneratedRegistry.swift"), "utf-8");
    expect(registry).toContain("enum GeneratedRegistry");
  });

  it("locks phones to portrait by default", async () => {
    await sync(projectDir);

    expect(readFileSync(manifestPath, "utf-8")).toContain('android:screenOrientation="portrait"');
    const [iphone] = readFileSync(join(iosAppDir, "Info.plist"), "utf-8").split(
      "UISupportedInterfaceOrientations~ipad",
    );
    expect(iphone).toContain("UIInterfaceOrientationPortrait");
    expect(iphone).not.toContain("UIInterfaceOrientationLandscape");
  });

  it('lets the app rotate with "orientation": "any"', async () => {
    const configPath = join(projectDir, "wefter.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf-8"));
    config.orientation = "any";
    writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");

    await sync(projectDir);

    expect(readFileSync(manifestPath, "utf-8")).not.toContain("android:screenOrientation");
    const [iphone] = readFileSync(join(iosAppDir, "Info.plist"), "utf-8").split(
      "UISupportedInterfaceOrientations~ipad",
    );
    expect(iphone).toContain("UIInterfaceOrientationLandscapeLeft");
  });

  it('injects landscape orientation into Android and iOS shells for "orientation": "landscape"', async () => {
    const configPath = join(projectDir, "wefter.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf-8"));
    config.orientation = "landscape";
    writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");

    await sync(projectDir);

    const androidManifest = readFileSync(manifestPath, "utf-8");
    expect(androidManifest).toContain('android:screenOrientation="sensorLandscape"');

    const androidGradle = readFileSync(buildGradlePath, "utf-8");
    expect(androidGradle).toContain('buildConfigField("boolean", "LANDSCAPE", "true")');

    const iosPlist = readFileSync(join(iosAppDir, "Info.plist"), "utf-8");
    expect(iosPlist).toContain("UIInterfaceOrientationLandscapeLeft");
    expect(iosPlist).toContain("UIInterfaceOrientationLandscapeRight");
    expect(iosPlist).not.toContain("UIInterfaceOrientationPortrait");

    const iosBuildConfig = readFileSync(join(iosAppDir, "BuildConfig.swift"), "utf-8");
    expect(iosBuildConfig).toContain("static let landscape = true");
  });

  it("registers each environment's deep links with both platforms, and reports them", async () => {
    const configPath = join(projectDir, "wefter.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf-8"));
    config.deepLinks = { schemes: ["myshop"], domains: ["shop.example.com"] };
    config.environments.development.deepLinks = { schemes: ["myshop-dev"], domains: [] };
    writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");

    const result = await sync(projectDir);

    expect(result.deepLinks.development).toEqual({ schemes: ["myshop-dev"], domains: [], paths: [] });
    expect(result.deepLinks.production).toEqual({ schemes: ["myshop"], domains: ["shop.example.com"], paths: [] });

    const appDir = join(projectDir, ".wefter/native/android/app");
    expect(readFileSync(manifestPath, "utf-8")).toContain('android:launchMode="singleTask"');
    expect(readFileSync(join(appDir, "src/development/AndroidManifest.xml"), "utf-8")).toContain(
      'android:scheme="myshop-dev"',
    );
    expect(readFileSync(join(appDir, "src/production/AndroidManifest.xml"), "utf-8")).toContain(
      'android:host="shop.example.com"',
    );

    const configDir = join(projectDir, ".wefter/native/ios/Config");
    expect(readFileSync(join(iosAppDir, "Info.plist"), "utf-8")).toContain("$(WEFTER_URL_SCHEME_1)");
    expect(readFileSync(join(configDir, "Environment-development.xcconfig"), "utf-8")).toContain(
      "WEFTER_URL_SCHEME_1 = myshop-dev",
    );
    expect(readFileSync(join(configDir, "Environment-production.xcconfig"), "utf-8")).toContain(
      "CODE_SIGN_ENTITLEMENTS = WefterBridge/Entitlements-production.entitlements",
    );
    expect(existsSync(join(iosAppDir, "Entitlements-production.entitlements"))).toBe(true);
  });
});

describe("sync: plugin compatibility", () => {
  /** Merges fields into a test-project plugin's plugin.json. */
  function editPluginJson(plugin: string, fields: Record<string, unknown>): void {
    const path = join(projectDir, "plugins", plugin, "plugin.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), ...fields }));
  }

  it("warns once about plugins without a wefter range, and passes plugins whose range includes the CLI", async () => {
    editPluginJson("ping-test", { wefter: wefterRangeFor(CLI_VERSION) });

    const result = await sync(projectDir);

    expect(result.warnings).toContain(
      'Plugin "device-info" doesn\'t say which Wefter CLI versions it works with ("wefter" in plugin.json).',
    );
    expect(result.warnings.join("\n")).not.toContain('"ping-test" doesn\'t say');
  });

  it("fails before touching the native projects when a plugin needs another CLI version", async () => {
    editPluginJson("device-info", { wefter: ">=99 <100" });

    await expect(sync(projectDir)).rejects.toThrow(/Plugin "device-info" works with Wefter CLI >=99 <100/);
    expect(existsSync(join(projectDir, ".wefter/native"))).toBe(false);
  });

  it("fails when a plugin uses a plugin.json format this CLI doesn't know", async () => {
    editPluginJson("device-info", { manifestVersion: 99 });

    await expect(sync(projectDir)).rejects.toThrow(/needs a newer Wefter CLI/);
  });

  it("fails when two plugins ship the same native file, naming both", async () => {
    writeFileSync(join(projectDir, "plugins/device-info/android/Helpers.kt"), "package x\n\nclass DeviceInfoHelpers\n");
    writeFileSync(join(projectDir, "plugins/ping-test/android/Helpers.kt"), "package x\n\nclass PingTestHelpers\n");

    await expect(sync(projectDir)).rejects.toThrow(
      /Plugins "device-info" and "ping-test" both ship android\/Helpers.kt/,
    );
  });

  it("fails when two plugins declare the same top-level type", async () => {
    writeFileSync(join(projectDir, "plugins/device-info/android/DeviceInfoUtils.kt"), "package x\n\nobject Utils\n");
    writeFileSync(join(projectDir, "plugins/ping-test/android/PingTestUtils.kt"), "package x\n\nobject Utils\n");

    await expect(sync(projectDir)).rejects.toThrow(/both declare a top-level type "Utils" in android\//);
  });

  it("leaves a plugin's android/ source out when its platforms list only ios", async () => {
    mkdirSync(join(projectDir, "plugins/device-info/ios"), { recursive: true });
    writeFileSync(
      join(projectDir, "plugins/device-info/ios/DeviceInfoPlugin.swift"),
      "import Foundation\nfinal class DeviceInfoPlugin: WefterPlugin {}\n",
    );
    editPluginJson("device-info", { platforms: ["ios"], methods: [] });

    const result = await sync(projectDir);

    expect(readdirSync(pluginSourceDir)).toEqual(["PingTestPlugin.kt"]);
    expect(result.iosPluginsWithNativeSource).toEqual(["device-info"]);
    expect(result.warnings).toContain(
      'Plugin "device-info" doesn\'t support android: its methods reject with UNKNOWN_PLUGIN there.',
    );
  });
});

describe("sync: iOS entitlements and Android components from plugins", () => {
  const iosApp = () => join(projectDir, ".wefter/native/ios/WefterBridge");
  const iosConfig = () => join(projectDir, ".wefter/native/ios/Config");
  const configPath = () => join(projectDir, "wefter.config.json");

  /** Turns device-info into a push plugin with iOS source and the given plugin.json fields. */
  function makePushPlugin(fields: Record<string, unknown>, plugin = "device-info"): void {
    mkdirSync(join(projectDir, "plugins", plugin, "ios"), { recursive: true });
    const className = plugin === "device-info" ? "DeviceInfoPlugin" : "PingTestPlugin";
    writeFileSync(
      join(projectDir, "plugins", plugin, "ios", `${className}.swift`),
      `import Foundation\nfinal class ${className}: WefterPlugin {}\n`,
    );
    const path = join(projectDir, "plugins", plugin, "plugin.json");
    writeFileSync(
      path,
      JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), manifestVersion: 2, methods: [], ...fields }),
    );
  }

  function editConfig(fields: Record<string, unknown>): void {
    writeFileSync(configPath(), JSON.stringify({ ...JSON.parse(readFileSync(configPath(), "utf-8")), ...fields }));
  }

  it("writes a plugin's entitlements for every environment and points each xcconfig at its file", async () => {
    makePushPlugin({ ios: { entitlements: { "aps-environment": "development" } } });

    const result = await sync(projectDir);

    expect(result.iosEntitlements).toEqual({
      development: { "aps-environment": "$(WEFTER_PUSH_ENVIRONMENT)" },
      production: { "aps-environment": "$(WEFTER_PUSH_ENVIRONMENT)" },
    });
    for (const env of ["development", "production"]) {
      expect(readFileSync(join(iosApp(), `Entitlements-${env}.entitlements`), "utf-8")).toContain(
        "<key>aps-environment</key>\n\t<string>$(WEFTER_PUSH_ENVIRONMENT)</string>",
      );
      expect(readFileSync(join(iosConfig(), `Environment-${env}.xcconfig`), "utf-8")).toContain(
        `CODE_SIGN_ENTITLEMENTS = WefterBridge/Entitlements-${env}.entitlements`,
      );
    }
  });

  it("lets the app override a plugin's entitlement, per environment over top level, and remove one with null", async () => {
    makePushPlugin({ ios: { entitlements: { "aps-environment": "development", "com.example.extra": true } } });
    const config = JSON.parse(readFileSync(configPath(), "utf-8"));
    config.ios = { entitlements: { "com.example.extra": null } };
    config.environments.production.ios = { entitlements: { "aps-environment": "production" } };
    writeFileSync(configPath(), JSON.stringify(config));

    const result = await sync(projectDir);

    expect(result.iosEntitlements.development).toEqual({ "aps-environment": "$(WEFTER_PUSH_ENVIRONMENT)" });
    expect(result.iosEntitlements.production).toEqual({ "aps-environment": "production" });
  });

  it("removes the entitlements file and setting when the plugin goes away", async () => {
    makePushPlugin({ ios: { entitlements: { "aps-environment": "development" } } });
    await sync(projectDir);
    editConfig({ plugins: ["ping-test"] });

    await sync(projectDir);

    expect(existsSync(join(iosApp(), "Entitlements-production.entitlements"))).toBe(false);
    expect(readFileSync(join(iosConfig(), "Environment-production.xcconfig"), "utf-8")).not.toContain(
      "CODE_SIGN_ENTITLEMENTS",
    );
  });

  it("fails before touching the native projects when two plugins want different values, naming both", async () => {
    makePushPlugin({ ios: { entitlements: { "aps-environment": "development" } } });
    makePushPlugin({ ios: { entitlements: { "aps-environment": "production" } } }, "ping-test");

    await expect(sync(projectDir)).rejects.toThrow(
      /"aps-environment": plugin "device-info" sets "development", but plugin "ping-test" sets "production"/,
    );
    expect(existsSync(join(projectDir, ".wefter/native"))).toBe(false);
  });

  it("warns about an entitlement Apple must approve", async () => {
    makePushPlugin({ ios: { entitlements: { "com.apple.developer.healthkit": true } } });

    const result = await sync(projectDir);

    expect(result.warnings).toContain(
      'iOS entitlement "com.apple.developer.healthkit" (development, production) needs Apple\'s approval: request ' +
        "it for the App ID in your Apple Developer account before signing.",
    );
  });

  it("weaves a plugin's service and boot receiver into AndroidManifest.xml", async () => {
    writeFileSync(
      join(projectDir, "plugins/device-info/android/DeviceInfoReceivers.kt"),
      "package x\n\nclass DeviceInfoMessagingService\nclass DeviceInfoBootReceiver\n",
    );
    makePushPlugin({
      permissions: { android: ["android.permission.INTERNET", "android.permission.RECEIVE_BOOT_COMPLETED"] },
      android: {
        manifestEntries: [
          {
            type: "service",
            name: ".DeviceInfoMessagingService",
            intentFilters: [{ action: "com.google.firebase.MESSAGING_EVENT" }],
          },
          {
            type: "receiver",
            name: ".DeviceInfoBootReceiver",
            exported: true,
            intentFilters: [{ action: "android.intent.action.BOOT_COMPLETED" }],
          },
        ],
      },
    });

    const result = await sync(projectDir);

    const manifest = readFileSync(manifestPath, "utf-8");
    expect(manifest).toContain('<service\n            android:name=".DeviceInfoMessagingService"');
    expect(manifest).toContain('<receiver\n            android:name=".DeviceInfoBootReceiver"');
    expect(result.manifestEntriesAdded.map((e) => e.type)).toEqual(["service", "receiver"]);
  });
});

describe("sync: Info.plist keys, Android meta-data and queries, and plugin resources", () => {
  const iosApp = () => join(projectDir, ".wefter/native/ios/WefterBridge");
  const configPath = () => join(projectDir, "wefter.config.json");
  const androidApp = () => join(projectDir, ".wefter/native/android/app");

  /** Gives `plugin` iOS source, the given plugin.json fields (format 3) and extra files. */
  function makePlugin(
    fields: Record<string, unknown>,
    files: Record<string, string> = {},
    plugin = "device-info",
  ): void {
    const pluginDir = join(projectDir, "plugins", plugin);
    mkdirSync(join(pluginDir, "ios"), { recursive: true });
    const className = plugin === "device-info" ? "DeviceInfoPlugin" : "PingTestPlugin";
    writeFileSync(
      join(pluginDir, "ios", `${className}.swift`),
      `import Foundation\nfinal class ${className}: WefterPlugin {}\n`,
    );
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(pluginDir, path)), { recursive: true });
      writeFileSync(join(pluginDir, path), content);
    }
    const path = join(pluginDir, "plugin.json");
    writeFileSync(
      path,
      JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), manifestVersion: 3, methods: [], ...fields }),
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- edits arbitrary config shapes
  function editConfig(edit: (config: Record<string, any>) => void): void {
    const config = JSON.parse(readFileSync(configPath(), "utf-8"));
    edit(config);
    writeFileSync(configPath(), JSON.stringify(config));
  }

  const PRIVACY = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>NSPrivacyAccessedAPITypes</key>
	<array>
		<dict>
			<key>NSPrivacyAccessedAPIType</key>
			<string>NSPrivacyAccessedAPICategoryUserDefaults</string>
			<key>NSPrivacyAccessedAPITypeReasons</key>
			<array><string>CA92.1</string></array>
		</dict>
	</array>
</dict>
</plist>
`;

  it("writes plugins' Info.plist keys, combined with the app's overrides, and removes them with the plugin", async () => {
    makePlugin({ ios: { infoPlist: { UIBackgroundModes: ["remote-notification"], DeviceInfoFlag: true } } });
    makePlugin({ ios: { infoPlist: { UIBackgroundModes: ["fetch"] } } }, {}, "ping-test");
    editConfig((c) => (c.ios = { infoPlist: { DeviceInfoFlag: null, LSApplicationQueriesSchemes: ["wallet"] } }));

    const result = await sync(projectDir);

    expect(result.iosInfoPlistKeys).toEqual({
      LSApplicationQueriesSchemes: ["wallet"],
      UIBackgroundModes: ["remote-notification", "fetch"],
    });
    const plist = readFileSync(join(iosApp(), "Info.plist"), "utf-8");
    expect(plist).toContain(
      "<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>remote-notification</string>\n\t\t<string>fetch</string>\n\t</array>",
    );
    expect(plist).not.toContain("DeviceInfoFlag");

    editConfig((c) => {
      c.plugins = ["ping-test"];
      delete c.ios;
    });
    makePlugin({ ios: { infoPlist: {} } }, {}, "ping-test");
    await sync(projectDir);
    expect(readFileSync(join(iosApp(), "Info.plist"), "utf-8")).toContain(
      "<!-- WEFTER-INFOPLIST-START -->\n\t<!-- WEFTER-INFOPLIST-END -->",
    );
  });

  it("fails before touching the native projects when plugins set different Info.plist values", async () => {
    makePlugin({ ios: { infoPlist: { SharedFlag: true } } });
    makePlugin({ ios: { infoPlist: { SharedFlag: false } } }, {}, "ping-test");

    await expect(sync(projectDir)).rejects.toThrow(/iOS Info.plist keys conflict:[\s\S]*"SharedFlag"/);
    expect(existsSync(join(projectDir, ".wefter/native"))).toBe(false);
  });

  it("writes application meta-data from pluginConfig and one <queries>, with the app overriding meta-data", async () => {
    makePlugin({
      android: {
        metaData: [
          { name: "com.example.sdk.API_KEY", value: "${sdkKey}" },
          { name: "com.example.sdk.MODE", value: "plugin" },
        ],
        queries: {
          packages: ["com.example.wallet"],
          intents: [{ action: "android.intent.action.VIEW", data: { scheme: "https" } }],
        },
      },
    });
    editConfig((c) => {
      c.pluginConfig = { ...c.pluginConfig, sdkKey: "secret" };
      c.android = { metaData: { "com.example.sdk.MODE": { value: "app" } } };
    });

    const result = await sync(projectDir);

    const manifest = readFileSync(manifestPath, "utf-8");
    expect(manifest).toContain('<meta-data android:name="com.example.sdk.API_KEY" android:value="secret" />');
    expect(manifest).toContain('<meta-data android:name="com.example.sdk.MODE" android:value="app" />');
    expect(manifest).toContain('<package android:name="com.example.wallet" />');
    expect(result.androidApplicationExtras.queries.packages).toEqual(["com.example.wallet"]);
  });

  it("copies resources into both projects, adds them to Gradle and merges the privacy manifest", async () => {
    makePlugin(
      {},
      {
        "resources/android/drawable/device_info_ic_stat.xml": "<vector />",
        "resources/ios/device_info_chime.caf": "CAF",
        "resources/ios/PrivacyInfo.xcprivacy": PRIVACY,
      },
    );

    const result = await sync(projectDir);

    expect(result.pluginResources).toEqual({ android: ["device-info"], ios: ["device-info"] });
    expect(existsSync(join(androidApp(), "src/main/res-plugins/device-info/drawable/device_info_ic_stat.xml"))).toBe(
      true,
    );
    expect(readFileSync(buildGradlePath, "utf-8")).toContain(
      'sourceSets.getByName("main").res.srcDirs("src/main/res-plugins/device-info")',
    );
    expect(readFileSync(join(iosApp(), "Resources/Plugins/device-info/device_info_chime.caf"), "utf-8")).toBe("CAF");
    expect(existsSync(join(iosApp(), "Resources/Plugins/device-info/PrivacyInfo.xcprivacy"))).toBe(false);
    expect(result.privacyManifestSources).toEqual(["device-info"]);
    expect(readFileSync(join(iosApp(), "PrivacyInfo.xcprivacy"), "utf-8")).toContain(
      "<string>NSPrivacyAccessedAPICategoryUserDefaults</string>",
    );

    editConfig((c) => (c.plugins = ["ping-test"]));
    await sync(projectDir);
    expect(existsSync(join(androidApp(), "src/main/res-plugins"))).toBe(false);
    expect(readFileSync(buildGradlePath, "utf-8")).not.toContain("res.srcDirs");
    expect(existsSync(join(iosApp(), "Resources/Plugins"))).toBe(false);
    expect(readFileSync(join(iosApp(), "PrivacyInfo.xcprivacy"), "utf-8")).not.toContain(
      "NSPrivacyAccessedAPICategoryUserDefaults",
    );
  });

  it("merges the app's own privacy manifest from ios.privacyManifest", async () => {
    writeFileSync(join(projectDir, "PrivacyInfo.xcprivacy"), PRIVACY);
    editConfig((c) => (c.ios = { privacyManifest: "PrivacyInfo.xcprivacy" }));

    const result = await sync(projectDir);

    expect(result.privacyManifestSources).toEqual(["the app"]);
    expect(readFileSync(join(iosApp(), "PrivacyInfo.xcprivacy"), "utf-8")).toContain("CA92.1");
  });

  it("fails when two plugins ship a resource with the same name", async () => {
    makePlugin({}, { "resources/android/raw/chime.wav": "" });
    makePlugin({}, { "resources/android/raw/chime.wav": "" }, "ping-test");

    await expect(sync(projectDir)).rejects.toThrow(
      /Android resource "raw\/chime" is provided by "device-info" and "ping-test"/,
    );
  });
});

describe("sync: Gradle platforms, prebuilt libraries and Maven repositories", () => {
  const configPath = () => join(projectDir, "wefter.config.json");
  const androidRoot = () => join(projectDir, ".wefter/native/android");
  const nativeDeps = () => join(projectDir, ".wefter/native/ios/NativeDependencies");

  /** Gives `plugin` iOS source, the given nativeDependencies (format 4) and extra files. */
  function makePlugin(
    nativeDependencies: Record<string, unknown>,
    files: Record<string, string> = {},
    plugin = "device-info",
  ): void {
    const pluginDir = join(projectDir, "plugins", plugin);
    mkdirSync(join(pluginDir, "ios"), { recursive: true });
    const className = plugin === "device-info" ? "DeviceInfoPlugin" : "PingTestPlugin";
    writeFileSync(
      join(pluginDir, "ios", `${className}.swift`),
      `import Foundation\nfinal class ${className}: WefterPlugin {}\n`,
    );
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(pluginDir, path)), { recursive: true });
      writeFileSync(join(pluginDir, path), content);
    }
    const path = join(pluginDir, "plugin.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, "utf-8")),
        manifestVersion: 4,
        methods: [],
        nativeDependencies,
      }),
    );
  }

  function editConfig(edit: (config: Record<string, Record<string, unknown>>) => void): void {
    const config = JSON.parse(readFileSync(configPath(), "utf-8"));
    edit(config);
    writeFileSync(configPath(), JSON.stringify(config));
  }

  const BOM = (version: string) => ({ platform: `com.google.firebase:firebase-bom:${version}` });

  it("shares one BoM between plugins and writes versionless libraries", async () => {
    makePlugin({ android: { gradle: [BOM("35.1.0"), "com.google.firebase:firebase-messaging"] } });
    makePlugin({ android: { gradle: [BOM("35.1.0"), "com.google.firebase:firebase-analytics"] } }, {}, "ping-test");

    const result = await sync(projectDir);

    const gradle = readFileSync(buildGradlePath, "utf-8");
    expect(gradle.match(/implementation\(platform\("com.google.firebase:firebase-bom:35.1.0"\)\)/g)).toHaveLength(1);
    expect(gradle).toContain('implementation("com.google.firebase:firebase-messaging")');
    expect(result.gradleDepsAdded).toContain("platform(com.google.firebase:firebase-bom:35.1.0)");
  });

  it("fails before touching the native projects on two BoM versions, and the app's pin settles it", async () => {
    makePlugin({ android: { gradle: [BOM("35.1.0")] } });
    makePlugin({ android: { gradle: [BOM("34.0.0")] } }, {}, "ping-test");

    await expect(sync(projectDir)).rejects.toThrow(
      /Gradle platform "com.google.firebase:firebase-bom" is used at different versions/,
    );
    expect(existsSync(join(projectDir, ".wefter/native"))).toBe(false);

    editConfig((c) => (c.android = { platformVersions: { "com.google.firebase:firebase-bom": "35.1.0" } }));
    await sync(projectDir);
    expect(readFileSync(buildGradlePath, "utf-8")).toContain(
      'implementation(platform("com.google.firebase:firebase-bom:35.1.0"))',
    );
  });

  it("copies a local .aar and .xcframework in, links them, and removes them with the plugin", async () => {
    makePlugin(
      { android: { aars: ["libs/device-info-sdk.aar"] }, ios: { xcframeworks: ["libs/DeviceInfoSDK.xcframework"] } },
      { "libs/device-info-sdk.aar": "AAR", "libs/DeviceInfoSDK.xcframework/Info.plist": "<plist/>" },
    );

    const result = await sync(projectDir);

    expect(result.binaries).toEqual({
      android: ["libs/plugins/device-info/device-info-sdk.aar"],
      ios: ["DeviceInfoSDK"],
    });
    expect(readFileSync(join(androidRoot(), "app/libs/plugins/device-info/device-info-sdk.aar"), "utf-8")).toBe("AAR");
    expect(readFileSync(buildGradlePath, "utf-8")).toContain(
      'implementation(files("libs/plugins/device-info/device-info-sdk.aar"))',
    );
    expect(existsSync(join(nativeDeps(), "Binaries/device-info/DeviceInfoSDK.xcframework/Info.plist"))).toBe(true);
    expect(readFileSync(join(nativeDeps(), "Package.swift"), "utf-8")).toContain(
      '.binaryTarget(name: "DeviceInfoSDK", path: "Binaries/device-info/DeviceInfoSDK.xcframework")',
    );

    editConfig((c) => (c.plugins = ["ping-test"] as never));
    await sync(projectDir);
    expect(existsSync(join(androidRoot(), "app/libs/plugins"))).toBe(false);
    expect(existsSync(join(nativeDeps(), "Binaries"))).toBe(false);
    expect(readFileSync(join(nativeDeps(), "Package.swift"), "utf-8")).not.toContain("binaryTarget");
  });

  it("fails when a binary's checksum doesn't match", async () => {
    makePlugin({ android: { aars: [{ path: "libs/sdk.aar", sha256: "0".repeat(64) }] } }, { "libs/sdk.aar": "AAR" });

    await expect(sync(projectDir)).rejects.toThrow(/has SHA-256 [0-9a-f]{64}, but plugin.json expects 0{64}/);
  });

  it("writes extra Maven repositories with credentials from the app's environment variable names", async () => {
    makePlugin({ android: { repositories: [{ url: "https://maven.vendor.example/releases" }] } });
    editConfig(
      (c) =>
        (c.android = {
          repositoryCredentials: {
            "https://maven.vendor.example/releases": { usernameEnv: "VENDOR_USER", passwordEnv: "VENDOR_TOKEN" },
          },
        }),
    );

    const result = await sync(projectDir);

    const settings = readFileSync(join(androidRoot(), "settings.gradle.kts"), "utf-8");
    expect(settings).toContain('url = uri("https://maven.vendor.example/releases")');
    expect(settings).toContain('password = System.getenv("VENDOR_TOKEN")');
    expect(result.mavenRepositories).toEqual([
      { url: "https://maven.vendor.example/releases", pluginNames: ["device-info"] },
    ]);
  });
});

describe("sync: app lifecycle hooks and background tasks", () => {
  const iosAppDir = () => join(projectDir, ".wefter/native/ios/WefterBridge");

  /** Gives device-info Android and iOS source with app lifecycle hooks, and the given plugin.json fields. */
  function makeHookPlugin(fields: Record<string, unknown> = {}, plugin = "device-info"): void {
    const pluginDir = join(projectDir, "plugins", plugin);
    const className = plugin === "device-info" ? "DeviceInfoPlugin" : "PingTestPlugin";
    mkdirSync(join(pluginDir, "android"), { recursive: true });
    mkdirSync(join(pluginDir, "ios"), { recursive: true });
    writeFileSync(
      join(pluginDir, "android", `${className}.kt`),
      `package dev.wefter.bridge\n\nimport android.app.Application\n\nclass ${className} {\n` +
        `    companion object {\n        fun onApplicationCreate(app: Application) {}\n    }\n}\n`,
    );
    writeFileSync(
      join(pluginDir, "ios", `${className}.swift`),
      `import UIKit\nimport BackgroundTasks\n\nfinal class ${className}: WefterPlugin {\n` +
        `    override class func appDidFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) throws {}\n` +
        `    override class func performBackgroundTask(_ task: BGTask) throws {}\n}\n`,
    );
    const path = join(pluginDir, "plugin.json");
    writeFileSync(
      path,
      JSON.stringify({ ...JSON.parse(readFileSync(path, "utf-8")), manifestVersion: 5, methods: [], ...fields }),
    );
  }

  it("calls the hooks from WefterApplication and PluginHost, and registers background tasks", async () => {
    makeHookPlugin({ ios: { backgroundTasks: ["com.example.refresh"], infoPlist: { UIBackgroundModes: ["fetch"] } } });

    const result = await sync(projectDir);

    expect(readFileSync(manifestPath, "utf-8")).toContain('android:name=".WefterApplication"');
    expect(existsSync(join(dirname(generatedFile), "WefterApplication.kt"))).toBe(true);
    expect(readFileSync(generatedFile, "utf-8")).toContain(
      'runPluginHook("device-info", "onApplicationCreate") { DeviceInfoPlugin.onApplicationCreate(app) }',
    );
    const registry = readFileSync(join(iosAppDir(), "GeneratedRegistry.swift"), "utf-8");
    expect(registry).toContain('("device-info", DeviceInfoPlugin.self),');
    expect(registry).toContain('("com.example.refresh", "device-info", DeviceInfoPlugin.self),');
    const plist = readFileSync(join(iosAppDir(), "Info.plist"), "utf-8");
    expect(plist).toMatch(
      /<key>BGTaskSchedulerPermittedIdentifiers<\/key>\s*<array>\s*<string>com.example.refresh<\/string>/,
    );
    expect(result.appHooks).toEqual({
      launch: { android: ["device-info"], ios: ["device-info"] },
      any: { android: ["device-info"], ios: ["device-info"] },
      backgroundTasks: [{ identifier: "com.example.refresh", plugin: "device-info" }],
    });
    expect(result.warnings.filter((w) => w.includes("Background task"))).toEqual([]);

    rmSync(join(projectDir, "plugins/device-info/ios"), { recursive: true });
    writeFileSync(join(projectDir, "plugins/device-info/plugin.json"), JSON.stringify({ name: "device-info" }));
    writeFileSync(join(projectDir, "plugins/device-info/android/DeviceInfoPlugin.kt"), "class DeviceInfoPlugin\n");
    await sync(projectDir);
    expect(readFileSync(generatedFile, "utf-8")).not.toContain("DeviceInfoPlugin.onApplicationCreate");
    expect(readFileSync(join(iosAppDir(), "Info.plist"), "utf-8")).not.toContain("com.example.refresh");
  });

  it("fails when two plugins register the same background task", async () => {
    makeHookPlugin({ ios: { backgroundTasks: ["com.example.refresh"] } });
    makeHookPlugin({ ios: { backgroundTasks: ["com.example.refresh"] } }, "ping-test");

    await expect(sync(projectDir)).rejects.toThrow(
      /Background task "com.example.refresh" is declared by both "device-info" and "ping-test"/,
    );
    expect(existsSync(join(projectDir, ".wefter/native"))).toBe(false);
  });

  it("leaves out a task the app removes from BGTaskSchedulerPermittedIdentifiers, with a warning", async () => {
    makeHookPlugin({ ios: { backgroundTasks: ["com.example.refresh"] } });
    const configPath = join(projectDir, "wefter.config.json");
    const config = JSON.parse(readFileSync(configPath, "utf-8"));
    writeFileSync(
      configPath,
      JSON.stringify({ ...config, ios: { infoPlist: { BGTaskSchedulerPermittedIdentifiers: null } } }),
    );

    const result = await sync(projectDir);

    expect(readFileSync(join(iosAppDir(), "GeneratedRegistry.swift"), "utf-8")).not.toContain("com.example.refresh");
    expect(result.warnings).toContain(
      `Background task "com.example.refresh" of plugin "device-info" is not registered: wefter.config.json's ` +
        `"ios.infoPlist" leaves it out of BGTaskSchedulerPermittedIdentifiers.`,
    );
  });

  it("warns an ejected project made from an older template that the hooks won't run", async () => {
    makeHookPlugin();
    await eject(projectDir);
    const ejectedManifest = join(projectDir, "android/app/src/main/AndroidManifest.xml");
    writeFileSync(
      ejectedManifest,
      readFileSync(ejectedManifest, "utf-8").replace('android:name=".WefterApplication"', ""),
    );
    writeFileSync(join(projectDir, "ios/WefterBridge/PluginHost.swift"), "final class PluginHost {}\n");

    const result = await sync(projectDir);

    expect(result.warnings.some((w) => w.includes("has no WefterApplication"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("PluginHost.swift, WefterPlugin.swift and AppDelegate.swift"))).toBe(
      true,
    );
  });

  it("warns an ejected project missing BackgroundBridge for any plugin that uses it", async () => {
    const pingDir = join(projectDir, "plugins/ping-test");
    mkdirSync(join(pingDir, "android"), { recursive: true });
    writeFileSync(
      join(pingDir, "android/PingTestPlugin.kt"),
      `package dev.wefter.bridge\n\nimport android.content.Context\nimport org.json.JSONObject\n\n` +
        `class PingTestPlugin(context: Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher) {\n` +
        `    @WefterMethod\n` +
        `    fun ping(payload: JSONObject, callback: (Result<Any>) -> Unit) {}\n` +
        `}\n`,
    );
    writeFileSync(
      join(pingDir, "plugin.json"),
      JSON.stringify({
        ...JSON.parse(readFileSync(join(pingDir, "plugin.json"), "utf-8")),
        manifestVersion: 6,
        methods: ["ping"],
        backgroundMethods: ["ping"],
      }),
    );

    const deviceIosDir = join(projectDir, "plugins/device-info/ios");
    mkdirSync(deviceIosDir, { recursive: true });
    writeFileSync(
      join(deviceIosDir, "DeviceInfoPlugin.swift"),
      `final class DeviceInfoPlugin: WefterPlugin {\n    func check() { _ = BackgroundBridge.self }\n}\n`,
    );

    await eject(projectDir);
    rmSync(join(projectDir, "android/app/src/main/java/com/example/app/BackgroundBridge.kt"), { force: true });
    rmSync(join(projectDir, "ios/WefterBridge/BackgroundBridge.swift"), { force: true });

    const result = await sync(projectDir);

    const warning = result.warnings.find((w) => w.includes("BackgroundBridge.kt and BackgroundBridge.swift"));
    expect(warning).toBeDefined();
    expect(warning).toContain('"ping-test"');
    expect(warning).toContain('"device-info"');
  });

  it("generates the notification icon when any Android plugin requests POST_NOTIFICATIONS", async () => {
    const pingDir = join(projectDir, "plugins/ping-test");
    const pingKt = join(pingDir, "android/PingTestPlugin.kt");
    writeFileSync(pingKt, `${readFileSync(pingKt, "utf-8")}\n// PERMISSION_DENIED\n`);
    const pingManifest = join(pingDir, "plugin.json");
    writeFileSync(
      pingManifest,
      JSON.stringify({
        ...JSON.parse(readFileSync(pingManifest, "utf-8")),
        permissions: { android: ["android.permission.POST_NOTIFICATIONS"] },
      }),
    );

    const result = await sync(projectDir);

    expect(
      existsSync(join(projectDir, ".wefter/native/android/app/src/main/res/drawable/wefter_notification_icon.xml")),
    ).toBe(true);
    expect(result.warnings.some((w) => w.includes("notifications.icon"))).toBe(true);
  });
});

describe("sync: capability lock", () => {
  const lockPath = () => join(projectDir, "wefter.capabilities.lock.json");
  const pingManifest = () => join(projectDir, "plugins/ping-test/plugin.json");

  function addPermission(permission: string): void {
    const manifest = JSON.parse(readFileSync(pingManifest(), "utf-8"));
    manifest.permissions = { android: [...(manifest.permissions?.android ?? []), permission] };
    writeFileSync(pingManifest(), JSON.stringify(manifest));
  }

  it("records every plugin's capabilities on the first sync", async () => {
    const result = await sync(projectDir);

    expect(result.capabilityLockCreated).toBe(true);
    expect(JSON.parse(readFileSync(lockPath(), "utf-8"))).toEqual({
      plugins: { "device-info": ["Android permission: android.permission.INTERNET"], "ping-test": [] },
    });
  });

  it("stops before touching the projects when an update asks for more, until it is accepted", async () => {
    await sync(projectDir);
    addPermission("android.permission.VIBRATE");
    const before = readFileSync(manifestPath, "utf-8");

    await expect(sync(projectDir)).rejects.toThrow(
      /ping-test:\n\s+\+ Android permission: android.permission.VIBRATE[\s\S]*--accept-capabilities/,
    );
    expect(readFileSync(manifestPath, "utf-8")).toBe(before);

    const declined = sync(projectDir, { confirmCapabilities: async () => false });
    await expect(declined).rejects.toThrow(/doesn't list/);

    const asked: unknown[] = [];
    const result = await sync(projectDir, { confirmCapabilities: async (added) => (asked.push(added), true) });
    expect(asked).toEqual([{ "ping-test": ["Android permission: android.permission.VIBRATE"] }]);
    expect(result.newCapabilities).toEqual({ "ping-test": ["Android permission: android.permission.VIBRATE"] });
    expect(readFileSync(manifestPath, "utf-8")).toContain("android.permission.VIBRATE");
    expect(JSON.parse(readFileSync(lockPath(), "utf-8")).plugins["ping-test"]).toEqual([
      "Android permission: android.permission.VIBRATE",
    ]);

    addPermission("android.permission.WAKE_LOCK");
    await expect(sync(projectDir, { acceptCapabilities: true })).resolves.toBeDefined();
  });

  it("drops capabilities a plugin no longer asks for without asking", async () => {
    addPermission("android.permission.VIBRATE");
    await sync(projectDir);
    writeFileSync(pingManifest(), JSON.stringify({ name: "ping-test" }));

    const result = await sync(projectDir);

    expect(result.newCapabilities).toEqual({});
    expect(JSON.parse(readFileSync(lockPath(), "utf-8")).plugins["ping-test"]).toEqual([]);
  });
});
