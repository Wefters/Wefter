import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  androidAppHookIssues,
  collectBackgroundTasks,
  extractAndroidAppHooks,
  extractIosAppHooks,
  iosBackgroundHookWarnings,
} from "../src/lifecycle-hooks.js";
import { mergeIosInfoPlistKeys } from "../src/merge-info-plist-keys.js";
import { generateRegistryKotlin } from "../src/codegen-android.js";
import { generateRegistrySwift } from "../src/codegen-ios.js";
import { featuresNeedingManifestVersion, manifestCompatibilityIssues } from "../src/plugin-compatibility.js";
import { validatePluginDirectory } from "../src/validate-plugin.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wefter-lifecycle-"));
});
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function plugin(name: string, fields: Record<string, unknown> = {}): DiscoveredPlugin {
  return {
    packageDir: join(root, name),
    manifest: PluginManifestSchema.parse({ name, manifestVersion: 5, ...fields }),
  };
}

const KOTLIN_WITH_HOOKS = `package dev.wefter.bridge

import android.app.Application
import android.content.res.Configuration

class AnalyticsPlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher) {
    companion object {
        fun onApplicationCreate(app: Application) {
            Sdk.start(app)
        }

        fun onTrimMemory(app: Application, level: Int) {}
    }
}
`;

const SWIFT_WITH_HOOKS = `import UIKit
import BackgroundTasks

final class SyncPlugin: WefterPlugin {
    override class func appDidFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) throws {
        Sdk.start()
    }

    public override class func didReceiveRemoteNotification(
        _ userInfo: [AnyHashable: Any],
        completion: @escaping (UIBackgroundFetchResult) -> Void
    ) throws -> Bool { false }

    override open class func performBackgroundTask(_ task: BGTask) throws {
        task.setTaskCompleted(success: true)
    }
}
`;

describe("finding app lifecycle hooks in source", () => {
  it("finds Android companion object hooks", () => {
    expect(extractAndroidAppHooks(KOTLIN_WITH_HOOKS)).toEqual(["onApplicationCreate", "onTrimMemory"]);
    expect(extractAndroidAppHooks("class P { fun onResume() {} }")).toEqual([]);
    expect(extractAndroidAppHooks("object : ComponentCallbacks2 { override fun onTrimMemory(level: Int) {} }")).toEqual(
      [],
    );
    expect(
      extractAndroidAppHooks("companion object { fun onApplicationCreate(app: android.app.Application) {} }"),
    ).toEqual(["onApplicationCreate"]);
    expect(androidAppHookIssues(KOTLIN_WITH_HOOKS)).toEqual([]);
  });

  it("rejects Android hooks outside a companion object or with the wrong parameters", () => {
    const outside = "class P { fun onApplicationCreate(app: Application) {} }";
    expect(androidAppHookIssues(outside)[0]).toContain("companion object");

    const wrong = "class P { companion object { fun onTrimMemory(app: Application) {} } }";
    expect(androidAppHookIssues(wrong)).toEqual([
      'android/ declares "onTrimMemory" with the wrong parameters: it must take (Application, Int).',
    ]);
  });

  it("finds iOS class func overrides, whatever the modifier order", () => {
    expect(extractIosAppHooks(SWIFT_WITH_HOOKS)).toEqual([
      "appDidFinishLaunching",
      "didReceiveRemoteNotification",
      "performBackgroundTask",
    ]);
    expect(extractIosAppHooks("override func appDidBecomeActive() {}")).toEqual([]);
  });
});

describe("background tasks", () => {
  it("adds them to BGTaskSchedulerPermittedIdentifiers, merged with the plugin's own list", () => {
    const keys = mergeIosInfoPlistKeys([
      plugin("a", {
        ios: {
          backgroundTasks: ["dev.a.refresh"],
          infoPlist: { BGTaskSchedulerPermittedIdentifiers: ["dev.a.other"], UIBackgroundModes: ["fetch"] },
        },
      }),
      plugin("b", { ios: { backgroundTasks: ["dev.b.clean"], infoPlist: { UIBackgroundModes: ["processing"] } } }),
    ]);
    expect(keys.BGTaskSchedulerPermittedIdentifiers).toEqual(["dev.a.other", "dev.a.refresh", "dev.b.clean"]);
    expect(keys.UIBackgroundModes).toEqual(["fetch", "processing"]);
  });

  it("collects them in plugin order and fails when two plugins share an identifier", () => {
    const plugins = [
      plugin("a", { ios: { backgroundTasks: ["dev.shared.task", "dev.a.refresh"] } }),
      plugin("b", { ios: { backgroundTasks: ["dev.shared.task"] } }),
    ];
    const result = collectBackgroundTasks(plugins, mergeIosInfoPlistKeys(plugins));
    expect(result.tasks).toEqual([
      { identifier: "dev.shared.task", plugin: "a" },
      { identifier: "dev.a.refresh", plugin: "a" },
    ]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('"dev.shared.task" is declared by both "a" and "b"');
  });

  it("skips tasks the app removed from BGTaskSchedulerPermittedIdentifiers", () => {
    const plugins = [plugin("a", { ios: { backgroundTasks: ["dev.a.refresh"] } })];
    const keys = mergeIosInfoPlistKeys(plugins, { BGTaskSchedulerPermittedIdentifiers: null });
    expect(collectBackgroundTasks(plugins, keys)).toEqual({
      tasks: [],
      skipped: [{ identifier: "dev.a.refresh", plugin: "a" }],
      errors: [],
    });
  });

  it("only accepts unique reverse-DNS identifiers", () => {
    expect(() => plugin("a", { ios: { backgroundTasks: ["refresh"] } })).toThrow(/reverse-DNS/);
    expect(() => plugin("a", { ios: { backgroundTasks: ["dev.a.x", "dev.a.x"] } })).toThrow(/unique/);
  });

  it("warns when the background mode a hook needs is missing", () => {
    const silent = plugin("a").manifest;
    expect(iosBackgroundHookWarnings(silent, ["didReceiveRemoteNotification"])[0]).toContain("remote-notification");
    const withMode = plugin("a", { ios: { infoPlist: { UIBackgroundModes: ["remote-notification"] } } }).manifest;
    expect(iosBackgroundHookWarnings(withMode, ["didReceiveRemoteNotification"])).toEqual([]);

    const tasks = plugin("a", { ios: { backgroundTasks: ["dev.a.refresh"] } }).manifest;
    const warnings = iosBackgroundHookWarnings(tasks, []);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('"fetch" or "processing"');
    expect(warnings[1]).toContain('doesn\'t override "performBackgroundTask"');

    expect(iosBackgroundHookWarnings(silent, ["performBackgroundTask"])[0]).toContain("never called");
  });
});

describe("registry code", () => {
  it("calls Android hooks in plugin order, each through runPluginHook", () => {
    const plugins = [plugin("analytics"), plugin("crash-reporter"), plugin("plain")];
    const kt = generateRegistryKotlin(
      plugins,
      "com.example.app",
      new Map([
        ["analytics", { methods: [], hooks: [], appHooks: ["onApplicationCreate", "onTrimMemory"] as const }],
        ["crash-reporter", { methods: [], hooks: [], appHooks: ["onApplicationCreate"] as const }],
      ]),
    );
    expect(kt).toContain(
      "    fun onApplicationCreate(app: Application) {\n" +
        '        runPluginHook("analytics", "onApplicationCreate") { AnalyticsPlugin.onApplicationCreate(app) }\n' +
        '        runPluginHook("crash-reporter", "onApplicationCreate") { CrashReporterPlugin.onApplicationCreate(app) }\n' +
        "    }",
    );
    expect(kt).toContain('runPluginHook("analytics", "onTrimMemory") { AnalyticsPlugin.onTrimMemory(app, level) }');
    expect(kt).toContain(
      '    @Suppress("UNUSED_PARAMETER")\n    fun onConfigurationChanged(app: Application, newConfig: Configuration) {\n\n    }',
    );
    expect(kt).toContain('Log.e("Wefter", "Plugin \\"$plugin\\" failed in $hook", e)');
    expect(kt).toContain("import android.app.Application");
  });

  it("creates a hook-only Android plugin that extends WefterPlugin like any other", () => {
    const kt = generateRegistryKotlin(
      [plugin("boot-log"), plugin("legacy")],
      "com.example.app",
      new Map([
        ["boot-log", { methods: [], hooks: [], appHooks: [], extendsWefterPlugin: true }],
        ["legacy", { methods: [], hooks: [] }],
      ]),
    );
    expect(kt).toContain("val bootLogPlugin = BootLogPlugin(context, dispatcher)");
    expect(kt).toContain('dispatcher.register("boot-log", BootLogPluginDispatch(bootLogPlugin))');
    expect(kt).toContain('dispatcher.register("legacy", LegacyPlugin())');
  });

  it("lists iOS plugin classes and background tasks for PluginHost", () => {
    const plugins = [plugin("sync"), plugin("analytics"), plugin("no-source")];
    const extraction = new Map([
      ["sync", { methods: [], hooks: [] }],
      ["analytics", { methods: [], hooks: [] }],
    ]);
    const swift = generateRegistrySwift(plugins, extraction, [
      { identifier: "dev.sync.refresh", plugin: "sync" },
      { identifier: "dev.none.task", plugin: "no-source" },
    ]);
    expect(swift).toContain(
      "static let pluginTypes: [(name: String, type: WefterPlugin.Type)] = [\n" +
        '        ("sync", SyncPlugin.self),\n' +
        '        ("analytics", AnalyticsPlugin.self),\n' +
        "    ]",
    );
    expect(swift).toContain('        ("dev.sync.refresh", "sync", SyncPlugin.self),\n    ]');
    expect(swift).not.toContain("dev.none.task");
  });

  it("writes empty lists without plugins", () => {
    const swift = generateRegistrySwift([]);
    expect(swift).toContain("static let pluginTypes: [(name: String, type: WefterPlugin.Type)] = []");
    expect(swift).toContain(
      "static let backgroundTasks: [(identifier: String, plugin: String, type: WefterPlugin.Type)] = []",
    );
    expect(swift).toContain("static let backgroundMethods: [String: Set<String>] = [:]");
  });
});

/** Writes a plugin package with native source and returns its folder. */
function writePlugin(name: string, json: Record<string, unknown>, kotlin?: string, swift?: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({ name, ...json }));
  if (kotlin !== undefined) {
    mkdirSync(join(dir, "android"));
    writeFileSync(join(dir, "android", "Plugin.kt"), kotlin);
  }
  if (swift !== undefined) {
    mkdirSync(join(dir, "ios"));
    writeFileSync(join(dir, "ios", "Plugin.swift"), swift);
  }
  return dir;
}

describe("validation and the plugin.json format", () => {
  it("needs format 5 for background tasks and app lifecycle hooks", () => {
    const dir = writePlugin("analytics", { manifestVersion: 4 }, KOTLIN_WITH_HOOKS);
    const manifest = PluginManifestSchema.parse({ name: "analytics", manifestVersion: 4 });
    expect(featuresNeedingManifestVersion(manifest, dir).map((f) => [f.feature, f.version])).toEqual([
      ['the "onApplicationCreate" app lifecycle hook', 5],
      ['the "onTrimMemory" app lifecycle hook', 5],
    ]);
    expect(manifestCompatibilityIssues(manifest, dir)[0]).toContain('"manifestVersion": 5');

    const tasks = PluginManifestSchema.parse({ name: "a", ios: { backgroundTasks: ["dev.a.refresh"] } });
    expect(featuresNeedingManifestVersion(tasks)).toEqual([{ feature: "ios.backgroundTasks", version: 5 }]);
  });

  it("returns the hooks it found, and warns about missing background modes", () => {
    const dir = writePlugin(
      "sync",
      { manifestVersion: 5, ios: { backgroundTasks: ["dev.sync.refresh"] } },
      KOTLIN_WITH_HOOKS.replace("AnalyticsPlugin", "SyncPlugin"),
      SWIFT_WITH_HOOKS,
    );
    const result = validatePluginDirectory(dir);
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.extraction?.appHooks).toEqual(["onApplicationCreate", "onTrimMemory"]);
    expect(result.extraction?.extendsWefterPlugin).toBe(true);
    expect(result.iosExtraction?.appHooks).toEqual([
      "appDidFinishLaunching",
      "didReceiveRemoteNotification",
      "performBackgroundTask",
    ]);
    expect(result.warnings?.filter((w) => w.includes("UIBackgroundModes"))).toHaveLength(2);
  });

  it("fails a plugin whose Android hook is outside a companion object", () => {
    const dir = writePlugin(
      "analytics",
      { manifestVersion: 5 },
      "class AnalyticsPlugin {\n    fun onApplicationCreate(app: Application) {}\n}\n",
    );
    const result = validatePluginDirectory(dir);
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toContain("companion object");
  });

  it("fails background tasks without an ios/ folder", () => {
    const dir = writePlugin(
      "analytics",
      { manifestVersion: 5, ios: { backgroundTasks: ["dev.a.refresh"] } },
      "class AnalyticsPlugin\n",
    );
    expect(validatePluginDirectory(dir).issues).toContain(
      'plugin.json declares "ios.backgroundTasks" but this plugin ships no ios/ directory.',
    );
  });
});
