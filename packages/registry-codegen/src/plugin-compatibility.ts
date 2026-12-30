/**
 * Checks that installed plugins can be used together with this Wefter CLI: the `plugin.json` format they
 * are written for, the CLI versions they accept, the platforms they support, and unique bridge names.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import type { DiscoveredPlugin } from "./scan-plugins.js";
import { describeUnknownManifestKey } from "./unknown-manifest-keys.js";
import { hasPluginResources } from "./plugin-resources.js";
import { extractAndroidAppHooks, extractIosAppHooks, HOOK_MANIFEST_VERSIONS } from "./lifecycle-hooks.js";
import { readPluginKotlinSource } from "./read-kotlin-source.js";
import { readPluginSwiftSource } from "./read-swift-source.js";
import { LATEST_MANIFEST_VERSION, type Platform, type PluginManifest } from "./schema/plugin-schema.js";

/** Both native platforms, in the order messages list them. */
export const ALL_PLATFORMS: readonly Platform[] = ["android", "ios"];

/**
 * The platforms a plugin supports: its `platforms` list when it has one, otherwise each platform it ships
 * an `android/` or `ios/` folder for.
 */
export function supportedPlatforms(plugin: DiscoveredPlugin): Platform[] {
  if (plugin.manifest.platforms) return ALL_PLATFORMS.filter((p) => plugin.manifest.platforms!.includes(p));
  return ALL_PLATFORMS.filter((p) => existsSync(join(plugin.packageDir, p)));
}

/** Whether a plugin's native code for `platform` goes into the app. */
export function supportsPlatform(plugin: DiscoveredPlugin, platform: Platform): boolean {
  return supportedPlatforms(plugin).includes(platform);
}

/**
 * The `plugin.json` fields a plugin uses that need a newer format than 1, with the format each needs. A CLI
 * that knows only format 1 would ignore them, so a plugin using them must declare at least that
 * `manifestVersion`. With `packageDir`, a `resources/` folder and app lifecycle hooks in the native source
 * count too: an older shell has no such hooks, so the plugin would not compile there.
 */
export function featuresNeedingManifestVersion(
  manifest: PluginManifest,
  packageDir?: string,
): Array<{ feature: string; version: number }> {
  const features: Array<{ feature: string; version: number }> = [];
  if (Object.keys(manifest.ios?.entitlements ?? {}).length > 0) {
    features.push({ feature: "ios.entitlements", version: 2 });
  }
  const entries = manifest.android?.manifestEntries ?? [];
  for (const type of new Set(entries.map((e) => e.type))) {
    if (type !== "activity") features.push({ feature: `a "${type}" manifest entry`, version: 2 });
  }
  if (entries.some((e) => (e.metaData ?? []).length > 0)) {
    features.push({ feature: "manifest entry metaData", version: 2 });
  }
  if (Object.keys(manifest.ios?.infoPlist ?? {}).length > 0) {
    features.push({ feature: "ios.infoPlist", version: 3 });
  }
  if ((manifest.android?.metaData ?? []).length > 0) {
    features.push({ feature: "android.metaData", version: 3 });
  }
  const queries = manifest.android?.queries;
  if ((queries?.packages ?? []).length > 0 || (queries?.intents ?? []).length > 0) {
    features.push({ feature: "android.queries", version: 3 });
  }
  const android = manifest.nativeDependencies?.android;
  if ((android?.gradle ?? []).some((d) => typeof d !== "string")) {
    features.push({ feature: "a Gradle platform (BoM)", version: 4 });
  }
  if ((android?.aars ?? []).length > 0) features.push({ feature: "nativeDependencies.android.aars", version: 4 });
  if ((android?.repositories ?? []).length > 0) {
    features.push({ feature: "nativeDependencies.android.repositories", version: 4 });
  }
  if ((manifest.nativeDependencies?.ios?.xcframeworks ?? []).length > 0) {
    features.push({ feature: "nativeDependencies.ios.xcframeworks", version: 4 });
  }
  if ((manifest.ios?.backgroundTasks ?? []).length > 0) features.push({ feature: "ios.backgroundTasks", version: 5 });
  if ((manifest.backgroundMethods ?? []).length > 0) features.push({ feature: "backgroundMethods", version: 6 });
  if (manifest.backgroundRunner !== undefined) features.push({ feature: "backgroundRunner", version: 6 });
  if ((manifest.doctor ?? []).length > 0) features.push({ feature: "doctor", version: 6 });
  if (manifest.android?.usesNotificationIcon) {
    features.push({ feature: "android.usesNotificationIcon", version: 6 });
  }
  if ((manifest.requires ?? []).length > 0) features.push({ feature: "requires", version: 6 });
  if (packageDir !== undefined) {
    for (const platform of ALL_PLATFORMS) {
      if (hasPluginResources(packageDir, platform)) features.push({ feature: `resources/${platform}/`, version: 3 });
    }
    const appHooks = [
      ...extractAndroidAppHooks(readPluginKotlinSource(packageDir)),
      ...extractIosAppHooks(readPluginSwiftSource(packageDir)),
    ];
    for (const hook of new Set(appHooks)) {
      features.push({ feature: `the "${hook}" app lifecycle hook`, version: HOOK_MANIFEST_VERSIONS[hook] ?? 5 });
    }
  }
  return features;
}

/**
 * Problems with a plugin's `manifestVersion` and `wefter` fields that can be found without knowing the CLI
 * version: a format newer than this CLI understands, fields that need a newer format than the plugin
 * declares, or a range that is not valid semver.
 */
export function manifestCompatibilityIssues(manifest: PluginManifest, packageDir?: string): string[] {
  const issues: string[] = [];
  if (manifest.manifestVersion > LATEST_MANIFEST_VERSION) {
    issues.push(
      `Plugin "${manifest.name}" uses plugin.json format ${manifest.manifestVersion}, but this Wefter CLI ` +
        `understands formats up to ${LATEST_MANIFEST_VERSION}. The plugin needs a newer Wefter CLI: update ` +
        `@wefterjs/cli.`,
    );
  }
  const tooOld = featuresNeedingManifestVersion(manifest, packageDir).filter(
    (f) => f.version > manifest.manifestVersion,
  );
  if (tooOld.length > 0) {
    const needed = Math.max(...tooOld.map((f) => f.version));
    issues.push(
      `Plugin "${manifest.name}" uses ${tooOld.map((f) => f.feature).join(", ")}, which ${tooOld.length === 1 ? "needs" : "need"} ` +
        `"manifestVersion": ${needed} or later in plugin.json (it declares ${manifest.manifestVersion}). An older ` +
        `Wefter CLI would ignore ${tooOld.length === 1 ? "it" : "them"} without saying so.`,
    );
  }
  if (manifest.wefter !== undefined && semver.validRange(manifest.wefter) === null) {
    issues.push(
      `Plugin "${manifest.name}" has an invalid "wefter" range "${manifest.wefter}". Use a semver range such ` +
        `as ">=1.3 <2".`,
    );
  }
  return issues;
}

/** The outcome of {@link checkPluginCompatibility}: errors stop the sync, warnings are only shown. */
export interface PluginCompatibilityResult {
  errors: string[];
  warnings: string[];
}

/**
 * Checks the installed plugins against this CLI and against each other:
 *
 * - each plugin's `manifestVersion` is one this CLI understands, and its `wefter` range is valid and
 *   includes `cliVersion` (a plugin without a range is allowed, with one warning listing all of them);
 * - no two plugins share a bridge `name`, which would make their methods unreachable;
 * - plugins that leave out a platform are named in a warning, since their methods reject there;
 * - every plugin another one `requires` is in the app;
 * - `plugin.json` keys this CLI doesn't know are named in a warning, since they are ignored.
 *
 * Pre-release CLI versions (`1.4.0-beta.1`) match a range as if they were the release.
 */
export function checkPluginCompatibility(plugins: DiscoveredPlugin[], cliVersion: string): PluginCompatibilityResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const withoutRange: string[] = [];

  for (const plugin of plugins) {
    const { manifest } = plugin;
    const issues = manifestCompatibilityIssues(manifest, plugin.packageDir);
    errors.push(...issues);

    if (manifest.wefter === undefined) {
      withoutRange.push(manifest.name);
    } else if (issues.length === 0 && !semver.satisfies(cliVersion, manifest.wefter, { includePrerelease: true })) {
      errors.push(
        `Plugin "${manifest.name}" works with Wefter CLI ${manifest.wefter}, but this is Wefter CLI ` +
          `${cliVersion}. Install a version of the plugin made for this CLI, or change the CLI version.`,
      );
    }

    const missing = ALL_PLATFORMS.filter((p) => !supportsPlatform(plugin, p));
    if (missing.length > 0) {
      warnings.push(
        `Plugin "${manifest.name}" doesn't support ${missing.join(" or ")}: its methods reject with ` +
          `UNKNOWN_PLUGIN there.`,
      );
    }

    for (const key of plugin.unknownKeys ?? []) {
      warnings.push(`Plugin "${manifest.name}": ${describeUnknownManifestKey(key)}`);
    }
  }

  const packagesByName = new Map<string, string[]>();
  for (const plugin of plugins) {
    const list = packagesByName.get(plugin.manifest.name) ?? [];
    list.push(plugin.packageDir);
    packagesByName.set(plugin.manifest.name, list);
  }
  for (const [name, dirs] of packagesByName) {
    if (dirs.length < 2) continue;
    errors.push(
      `${dirs.length} plugins use the bridge name "${name}" (${dirs.join(", ")}). A bridge name must be ` +
        `unique in an app: remove one of them from "plugins" in wefter.config.json, or ask the authors to rename ` +
        `theirs. Third-party plugins should prefix their bridge name with their organisation or product ` +
        `("acme-${name}"); unprefixed names are kept for @wefterjs plugins.`,
    );
  }

  for (const { manifest } of plugins) {
    for (const required of manifest.requires ?? []) {
      if (packagesByName.has(required)) continue;
      errors.push(
        `Plugin "${manifest.name}" needs the plugin "${required}", which this app doesn't have. Add it with ` +
          `\`wefter add\` (@wefterjs/${required} for an official plugin), or remove "${manifest.name}".`,
      );
    }
  }

  if (withoutRange.length > 0) {
    warnings.push(
      `${withoutRange.length === 1 ? "Plugin" : "Plugins"} ${withoutRange.map((n) => `"${n}"`).join(", ")} ` +
        `${withoutRange.length === 1 ? "doesn't" : "don't"} say which Wefter CLI versions ` +
        `${withoutRange.length === 1 ? "it works" : "they work"} with ("wefter" in plugin.json).`,
    );
  }

  return { errors, warnings };
}
