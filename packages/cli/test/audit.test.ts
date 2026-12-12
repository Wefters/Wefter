import { afterEach, describe, expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { audit } from "../src/commands/audit.js";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");
const fixtureTestProjectDir = join(fixturesDir, "test-project");

let projectDir: string;

afterEach(() => {
  if (projectDir) rmSync(projectDir, { recursive: true, force: true });
});

describe("audit", () => {
  it("reports the declared plugins, their permissions, and any drift/violations — without writing anything", async () => {
    projectDir = mkdtempSync(join(tmpdir(), "wefter-audit-"));
    cpSync(join(fixtureTestProjectDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
    cpSync(join(fixtureTestProjectDir, "wefter.config.json"), join(projectDir, "wefter.config.json"));

    const result = await audit(projectDir);

    expect(result.plugins.map((p) => p.name).sort()).toEqual(["device-info", "ping-test"]);
    const deviceInfo = result.plugins.find((p) => p.name === "device-info");
    expect(deviceInfo?.permissions).toEqual(["android.permission.INTERNET"]);
    expect(result.unresolvedRegisteredPlugins).toEqual([]);
    expect(result.permissionViolations).toEqual([]);
    expect(result.lockDrift).toEqual([]);
  });

  it("surfaces a declared-but-uninstalled plugin", async () => {
    projectDir = mkdtempSync(join(tmpdir(), "wefter-audit-"));
    cpSync(join(fixtureTestProjectDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
    const rawConfig = JSON.parse(readFileSync(join(fixtureTestProjectDir, "wefter.config.json"), "utf-8"));
    writeFileSync(
      join(projectDir, "wefter.config.json"),
      JSON.stringify({ ...rawConfig, plugins: ["device-info", "missing-plugin"] }),
    );

    const result = await audit(projectDir);

    expect(result.unresolvedRegisteredPlugins).toEqual(["missing-plugin"]);
  });
});

describe("audit: iOS entitlements", () => {
  it("lists each plugin's entitlements and warns about ones Apple must approve", async () => {
    projectDir = mkdtempSync(join(tmpdir(), "wefter-audit-"));
    cpSync(join(fixtureTestProjectDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
    cpSync(join(fixtureTestProjectDir, "wefter.config.json"), join(projectDir, "wefter.config.json"));
    const pluginJson = join(projectDir, "plugins/device-info/plugin.json");
    writeFileSync(
      pluginJson,
      JSON.stringify({
        ...JSON.parse(readFileSync(pluginJson, "utf-8")),
        manifestVersion: 2,
        ios: { entitlements: { "aps-environment": "development", "com.apple.developer.healthkit": true } },
      }),
    );

    const result = await audit(projectDir);

    expect(result.plugins.find((p) => p.name === "device-info")?.entitlements).toEqual({
      "aps-environment": "development",
      "com.apple.developer.healthkit": true,
    });
    expect(result.entitlementApprovalWarnings).toEqual([
      'device-info: asks for "com.apple.developer.healthkit", which Apple must approve for your App ID before you can sign the app.',
    ]);
  });
});

describe("audit: Info.plist keys, meta-data, queries and resources", () => {
  it("lists what each plugin adds and reports conflicts sync would fail on", async () => {
    projectDir = mkdtempSync(join(tmpdir(), "wefter-audit-"));
    cpSync(join(fixtureTestProjectDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
    cpSync(join(fixtureTestProjectDir, "wefter.config.json"), join(projectDir, "wefter.config.json"));
    const edit = (plugin: string, fields: Record<string, unknown>) => {
      const path = join(projectDir, "plugins", plugin, "plugin.json");
      writeFileSync(
        path,
        JSON.stringify({
          ...JSON.parse(readFileSync(path, "utf-8")),
          manifestVersion: 3,
          platforms: ["android", "ios"],
          ...fields,
        }),
      );
      mkdirSync(join(projectDir, "plugins", plugin, "ios"), { recursive: true });
    };
    edit("device-info", {
      ios: { infoPlist: { UIBackgroundModes: ["remote-notification"], SharedFlag: true } },
      android: {
        metaData: [{ name: "com.example.KEY", value: "v" }],
        queries: { packages: ["com.example.wallet"], intents: [{ action: "android.intent.action.VIEW" }] },
      },
    });
    edit("ping-test", { ios: { infoPlist: { SharedFlag: false } } });
    mkdirSync(join(projectDir, "plugins/device-info/resources/android/raw"), { recursive: true });
    writeFileSync(join(projectDir, "plugins/device-info/resources/android/raw/device_info_chime.wav"), "");

    const result = await audit(projectDir);

    const deviceInfo = result.plugins.find((p) => p.name === "device-info");
    expect(deviceInfo?.infoPlist).toEqual({ UIBackgroundModes: ["remote-notification"], SharedFlag: true });
    expect(deviceInfo?.metaData).toEqual(["com.example.KEY"]);
    expect(deviceInfo?.queries.packages).toEqual(["com.example.wallet"]);
    expect(deviceInfo?.resources).toEqual({ android: ["raw/device_info_chime"], ios: [] });
    expect(deviceInfo?.privacyManifest).toBe(false);
    expect(result.compatibilityErrors.join("\n")).toMatch(/iOS Info.plist keys conflict[\s\S]*"SharedFlag"/);
  });
});

describe("audit: platforms, binaries and repositories", () => {
  it("prints binaries with sizes and warns about missing checksums and extra repositories", async () => {
    projectDir = mkdtempSync(join(tmpdir(), "wefter-audit-"));
    cpSync(join(fixtureTestProjectDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
    cpSync(join(fixtureTestProjectDir, "wefter.config.json"), join(projectDir, "wefter.config.json"));
    const pluginDir = join(projectDir, "plugins/device-info");
    mkdirSync(join(pluginDir, "libs"), { recursive: true });
    writeFileSync(join(pluginDir, "libs/sdk.aar"), "12345");
    const path = join(pluginDir, "plugin.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, "utf-8")),
        manifestVersion: 4,
        nativeDependencies: {
          android: {
            gradle: [{ platform: "com.google.firebase:firebase-bom:35.1.0" }, "com.google.firebase:firebase-messaging"],
            aars: ["libs/sdk.aar"],
            repositories: [{ url: "https://jitpack.io" }],
          },
        },
      }),
    );

    const result = await audit(projectDir);

    const deviceInfo = result.plugins.find((p) => p.name === "device-info");
    expect(deviceInfo?.gradlePlatforms).toEqual(["com.google.firebase:firebase-bom:35.1.0"]);
    expect(deviceInfo?.gradleDependencies).toEqual(["com.google.firebase:firebase-messaging"]);
    expect(deviceInfo?.binaries).toEqual([{ platform: "android", path: "libs/sdk.aar", size: 5, hasChecksum: false }]);
    expect(result.binaryWarnings).toEqual([
      'device-info: ships libs/sdk.aar without a "sha256", so sync can\'t tell if the file changed.',
    ]);
    expect(result.repositoryWarnings[0]).toContain("device-info: adds the Maven repository https://jitpack.io");
  });
});

describe("audit: app lifecycle hooks", () => {
  it("lists each plugin's app hooks and background tasks, and the plugins that run code at launch", async () => {
    projectDir = mkdtempSync(join(tmpdir(), "wefter-audit-"));
    cpSync(join(fixtureTestProjectDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
    cpSync(join(fixtureTestProjectDir, "wefter.config.json"), join(projectDir, "wefter.config.json"));
    const pluginDir = join(projectDir, "plugins/device-info");
    writeFileSync(
      join(pluginDir, "android/DeviceInfoPlugin.kt"),
      "class DeviceInfoPlugin {\n    companion object {\n        fun onTrimMemory(app: Application, level: Int) {}\n    }\n}\n",
    );
    mkdirSync(join(pluginDir, "ios"));
    writeFileSync(
      join(pluginDir, "ios/DeviceInfoPlugin.swift"),
      "final class DeviceInfoPlugin: WefterPlugin {\n" +
        "    override class func appDidFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) throws {}\n}\n",
    );
    const path = join(pluginDir, "plugin.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, "utf-8")),
        manifestVersion: 5,
        ios: { backgroundTasks: ["com.example.refresh"] },
      }),
    );
    mkdirSync(join(projectDir, "plugins/ping-test/ios"));
    writeFileSync(join(projectDir, "plugins/ping-test/ios/PingTestPlugin.swift"), "final class PingTestPlugin {}\n");
    const ping = join(projectDir, "plugins/ping-test/plugin.json");
    writeFileSync(
      ping,
      JSON.stringify({ ...JSON.parse(readFileSync(ping, "utf-8")), ios: { backgroundTasks: ["com.example.refresh"] } }),
    );

    const result = await audit(projectDir);

    const deviceInfo = result.plugins.find((p) => p.name === "device-info");
    expect(deviceInfo?.appHooks).toEqual({ android: ["onTrimMemory"], ios: ["appDidFinishLaunching"] });
    expect(deviceInfo?.backgroundTasks).toEqual(["com.example.refresh"]);
    expect(result.launchHooks).toEqual(["device-info"]);
    expect(result.compatibilityErrors.some((e) => e.includes('"com.example.refresh" is declared by both'))).toBe(true);
  });
});
