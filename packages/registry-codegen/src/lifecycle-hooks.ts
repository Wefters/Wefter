/**
 * App lifecycle hooks: plugin code that runs outside the app's screen, at launch, on a silent push, during
 * a background task or when Android trims memory.
 *
 * Plugins are created with the screen, which is too late for SDKs that must start at launch and never
 * happens when iOS wakes the app in the background. So these hooks are static: `class func` overrides of
 * `WefterPlugin` on iOS, and companion object functions on Android. They are found by scanning the plugin's
 * source, like `@WefterMethod`.
 */

import type { DiscoveredPlugin } from "./scan-plugins.js";
import type { IosInfoPlistKeys } from "./merge-info-plist-keys.js";
import type { PluginManifest } from "./schema/plugin-schema.js";

/** Hooks an Android plugin can declare in its companion object, called from `WefterApplication`. */
export const ANDROID_APP_HOOKS = ["onApplicationCreate", "onTrimMemory", "onConfigurationChanged"] as const;
export type AndroidAppHook = (typeof ANDROID_APP_HOOKS)[number];

/** `class func` hooks an iOS plugin can override, called by `PluginHost` without a plugin instance. */
export const IOS_APP_HOOKS = [
  "appDidFinishLaunching",
  "didReceiveRemoteNotification",
  "performBackgroundTask",
  "handleEventsForBackgroundURLSession",
  "didReceiveNotificationResponse",
] as const;
export type IosAppHook = (typeof IOS_APP_HOOKS)[number];

/** The `plugin.json` format each hook came with: 5, unless listed here. */
export const HOOK_MANIFEST_VERSIONS: Readonly<Record<string, number>> = { didReceiveNotificationResponse: 6 };

/** The hooks that run code when the app launches, for `wefter audit`. */
export const LAUNCH_HOOKS: ReadonlySet<string> = new Set(["onApplicationCreate", "appDidFinishLaunching"]);

/** The parameters each Android hook takes, as types. Names are the plugin's own choice. */
const ANDROID_HOOK_PARAMETERS: Record<AndroidAppHook, string[]> = {
  onApplicationCreate: ["Application"],
  onTrimMemory: ["Application", "Int"],
  onConfigurationChanged: ["Application", "Configuration"],
};

/** A Kotlin parameter type, with or without its package (`Application` or `android.app.Application`). */
function kotlinType(type: string): string {
  // A regex built from String.raw so another regex can match Kotlin. Regex inception. Nobody gets out sane.
  const pkg = { Application: String.raw`android\.app\.`, Configuration: String.raw`android\.content\.res\.` }[type];
  return pkg ? String.raw`(?:${pkg})?${type}\b` : String.raw`${type}\b`;
}

/**
 * The Android hooks declared in Kotlin source, in {@link ANDROID_APP_HOOKS} order. A hook is a function of
 * that name whose first parameter is an `Application`, so the plugin's own `ComponentCallbacks2`
 * overrides (`onTrimMemory(level: Int)`) don't count.
 */
export function extractAndroidAppHooks(source: string): AndroidAppHook[] {
  return ANDROID_APP_HOOKS.filter((hook) =>
    new RegExp(String.raw`\bfun\s+${hook}\s*\(\s*\w+\s*:\s*${kotlinType("Application")}`).test(source),
  );
}

/**
 * Problems with the Android hooks in Kotlin source: a hook outside a companion object (the shell calls
 * `PluginClass.hook(…)`, which only reaches companion functions), or with the wrong parameters.
 */
export function androidAppHookIssues(source: string): string[] {
  const issues: string[] = [];
  const hooks = extractAndroidAppHooks(source);
  if (hooks.length > 0 && !/\bcompanion\s+object\b/.test(source)) {
    issues.push(
      `android/ declares ${hooks.map((h) => `"${h}"`).join(", ")} outside a companion object. App lifecycle ` +
        `hooks run before any plugin instance exists, so they go in the plugin class's companion object.`,
    );
  }
  for (const hook of hooks) {
    const types = ANDROID_HOOK_PARAMETERS[hook];
    const parameters = types.map((type) => String.raw`\w+\s*:\s*${kotlinType(type)}`).join(String.raw`\s*,\s*`);
    if (!new RegExp(String.raw`\bfun\s+${hook}\s*\(\s*${parameters}\s*\)`).test(source)) {
      issues.push(`android/ declares "${hook}" with the wrong parameters: it must take (${types.join(", ")}).`);
    }
  }
  return issues;
}

/** The iOS hooks a plugin's Swift source overrides, in {@link IOS_APP_HOOKS} order. */
export function extractIosAppHooks(source: string): IosAppHook[] {
  return IOS_APP_HOOKS.filter((hook) =>
    new RegExp(String.raw`\boverride\s+(?:(?:open|public)\s+)?class\s+func\s+${hook}\s*\(`).test(source),
  );
}

/** A background task a plugin registers on iOS, by its `BGTaskScheduler` identifier. */
export interface BackgroundTask {
  identifier: string;
  plugin: string;
}

/** The background task identifiers a plugin declares in `ios.backgroundTasks`. */
export function pluginBackgroundTasks(manifest: PluginManifest): string[] {
  return manifest.ios?.backgroundTasks ?? [];
}

/**
 * Collects the background tasks of all plugins, in plugin order.
 *
 * An identifier can only be registered once, so two plugins declaring the same one fail. iOS ends the app
 * when it registers an identifier missing from `BGTaskSchedulerPermittedIdentifiers`, so one the app removed
 * from that list (with its `ios.infoPlist` override) is left out and named in `skipped`.
 *
 * @param infoPlistKeys The merged `Info.plist` keys from `mergeIosInfoPlistKeys`.
 */
export function collectBackgroundTasks(
  plugins: DiscoveredPlugin[],
  infoPlistKeys: IosInfoPlistKeys,
): { tasks: BackgroundTask[]; skipped: BackgroundTask[]; errors: string[] } {
  const permittedValue = infoPlistKeys.BGTaskSchedulerPermittedIdentifiers;
  const permitted = new Set(Array.isArray(permittedValue) ? permittedValue.map(String) : []);
  const owners = new Map<string, string>();
  const tasks: BackgroundTask[] = [];
  const skipped: BackgroundTask[] = [];
  const errors: string[] = [];

  for (const plugin of plugins) {
    const name = plugin.manifest.name;
    for (const identifier of pluginBackgroundTasks(plugin.manifest)) {
      const owner = owners.get(identifier);
      if (owner !== undefined) {
        errors.push(
          `Background task "${identifier}" is declared by both "${owner}" and "${name}". An identifier can only ` +
            `be registered once; each plugin needs its own, such as one starting with its bundle id.`,
        );
        continue;
      }
      owners.set(identifier, name);
      (permitted.has(identifier) ? tasks : skipped).push({ identifier, plugin: name });
    }
  }
  return { tasks, skipped, errors };
}

/** The `UIBackgroundModes` a plugin declares in `ios.infoPlist`. */
function backgroundModes(manifest: PluginManifest): string[] {
  const modes = manifest.ios?.infoPlist?.UIBackgroundModes;
  return Array.isArray(modes) ? modes.map(String) : [];
}

/**
 * Warnings about a plugin's iOS background hooks: a hook iOS never calls because the background mode it
 * needs is missing, background tasks no hook handles, or a task hook with no task to handle.
 *
 * @param hooks The hooks found in the plugin's Swift source.
 */
export function iosBackgroundHookWarnings(manifest: PluginManifest, hooks: readonly IosAppHook[]): string[] {
  const warnings: string[] = [];
  const modes = backgroundModes(manifest);
  const tasks = pluginBackgroundTasks(manifest);
  if (hooks.includes("didReceiveRemoteNotification") && !modes.includes("remote-notification")) {
    warnings.push(
      `ios/ overrides "didReceiveRemoteNotification" but plugin.json doesn't add "remote-notification" to ` +
        `"ios.infoPlist.UIBackgroundModes", so iOS won't wake the app for silent pushes.`,
    );
  }
  if (tasks.length > 0 && !modes.includes("fetch") && !modes.includes("processing")) {
    warnings.push(
      `plugin.json declares "ios.backgroundTasks" but doesn't add "fetch" or "processing" to ` +
        `"ios.infoPlist.UIBackgroundModes", so iOS won't run them.`,
    );
  }
  if (tasks.length > 0 && !hooks.includes("performBackgroundTask")) {
    warnings.push(
      `plugin.json declares "ios.backgroundTasks" but ios/ doesn't override "performBackgroundTask", so each ` +
        `task ends as failed as soon as it starts.`,
    );
  }
  if (tasks.length === 0 && hooks.includes("performBackgroundTask")) {
    warnings.push(
      `ios/ overrides "performBackgroundTask" but plugin.json declares no "ios.backgroundTasks", so it is ` +
        `never called.`,
    );
  }
  return warnings;
}
