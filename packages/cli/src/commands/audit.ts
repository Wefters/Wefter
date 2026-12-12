/**
 * `wefter audit`: reports what the project's plugins add to the native app and anything that needs
 * attention, without changing files.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  auditPluginPermissions,
  collectAndroidResources,
  collectIosResources,
  findAndroidResourceClashes,
  findIosResourceClashes,
  mergeIosInfoPlistKeys,
  binarySize,
  collectMavenRepositories,
  findBinaryClashes,
  pluginBinaries,
  splitGradleDependencies,
  readPluginPrivacyManifest,
  checkPluginCompatibility,
  computeGradleMerge,
  extractRequiredPluginConfigKeys,
  findNativeSourceCollisions,
  needsAppleApproval,
  supportedPlatforms,
  supportsPlatform,
  type DiscoveredPlugin,
  type EntitlementValue,
  type ManifestQueries,
  type Platform,
  type PlistValue,
  collectBackgroundTasks,
  extractAndroidAppHooks,
  extractIosAppHooks,
  LAUNCH_HOOKS,
  pluginBackgroundTasks,
  readPluginKotlinSource,
  readPluginSwiftSource,
  type AndroidAppHook,
  type IosAppHook,
} from "@wefterjs/registry-codegen";
import { iosShellTemplatePath, shellTemplatePath } from "../native/shell-template.js";
import { CLI_VERSION } from "../internal/version.js";
import { loadWefterConfig, pluginsDirPath } from "../config/project-paths.js";
import { resolveRegisteredPlugins, unresolvedRegisteredPlugins } from "../plugins/registry.js";
import { checkLockDrift } from "../plugins/lockfile.js";

/** An Android component a plugin adds. */
export interface AuditComponentInfo {
  type: string;
  name: string;
  exported: boolean;
}

/**
 * What one plugin adds to the app. `wefter` is the plugin's range of supported Wefter CLI versions, or
 * `null` when it doesn't give one.
 */
export interface AuditPluginInfo {
  name: string;
  platforms: Platform[];
  wefter: string | null;
  permissions: string[];
  gradleDependencies: string[];
  components: AuditComponentInfo[];
  /** The iOS entitlements the plugin asks for. */
  entitlements: Record<string, EntitlementValue>;
  /** The `Info.plist` keys the plugin sets, such as `UIBackgroundModes`. */
  infoPlist: Record<string, PlistValue>;
  /** Names of the application-level Android `<meta-data>` the plugin adds. */
  metaData: string[];
  /** The other apps the plugin needs to see on Android 11+. */
  queries: ManifestQueries;
  /** The resources the plugin ships, as `type/name` (Android) and bundle names (iOS). */
  resources: { android: string[]; ios: string[] };
  /** Whether the plugin ships a privacy manifest that is merged into the app's. */
  privacyManifest: boolean;
  /** Gradle platforms (BoMs) the plugin uses. */
  gradlePlatforms: string[];
  /** Prebuilt libraries the plugin ships, with their size in bytes (`null` when missing). */
  binaries: AuditBinaryInfo[];
  /** Extra Maven repositories the plugin needs. */
  repositories: string[];
  /** App lifecycle hooks in the plugin's source, which run outside the app's screen (some at launch). */
  appHooks: { android: AndroidAppHook[]; ios: IosAppHook[] };
  /** The iOS background task identifiers the plugin registers. */
  backgroundTasks: string[];
}

/** A prebuilt library a plugin ships. */
export interface AuditBinaryInfo {
  platform: Platform;
  path: string;
  size: number | null;
  hasChecksum: boolean;
}

/**
 * The audit report.
 *
 * - `permissionViolations`: sensitive APIs used without the matching permission.
 * - `lockDrift`: plugins whose version changed since the last sync.
 * - `gradleConflicts`: dependencies requested at different major versions.
 * - `exportedComponentWarnings`: components other apps can start.
 * - `requiredConfigKeys`: `pluginConfig` keys that plugins need but are not set.
 * - `compatibilityErrors`: problems that make `wefter sync` fail: a plugin needing another CLI version, two
 *   plugins with one bridge name, clashing native files, types or resources, or `Info.plist` values that
 *   can't be merged.
 * - `compatibilityWarnings`: plugin compatibility problems that don't stop a sync.
 * - `entitlementApprovalWarnings`: plugins asking for iOS entitlements Apple must approve first.
 * - `binaryWarnings`: prebuilt libraries without a checksum, so a changed file would go unnoticed.
 * - `repositoryWarnings`: Maven repositories other than Google and Maven Central, which the app now trusts.
 * - `launchHooks`: plugins that run their own code every time the app launches, before the first screen.
 */
export interface AuditResult {
  plugins: AuditPluginInfo[];
  unresolvedRegisteredPlugins: string[];
  permissionViolations: string[];
  lockDrift: string[];
  gradleConflicts: string[];
  exportedComponentWarnings: string[];
  requiredConfigKeys: string[];
  compatibilityErrors: string[];
  compatibilityWarnings: string[];
  entitlementApprovalWarnings: string[];
  binaryWarnings: string[];
  repositoryWarnings: string[];
  launchHooks: string[];
}

/** Summarises a plugin's permissions, dependencies and components. */
function describePlugin(plugin: DiscoveredPlugin): AuditPluginInfo {
  return {
    name: plugin.manifest.name,
    platforms: supportedPlatforms(plugin),
    wefter: plugin.manifest.wefter ?? null,
    permissions: plugin.manifest.permissions?.android ?? [],
    gradleDependencies: splitGradleDependencies(plugin).libraries,
    gradlePlatforms: splitGradleDependencies(plugin).platforms,
    binaries: (["android", "ios"] as const).flatMap((platform) =>
      pluginBinaries(plugin, platform).map((binary) => ({
        platform,
        path: binary.path,
        size: existsSync(binary.absolutePath) ? binarySize(binary.absolutePath) : null,
        hasChecksum: binary.sha256 !== undefined,
      })),
    ),
    repositories: (plugin.manifest.nativeDependencies?.android?.repositories ?? []).map((r) => r.url),
    components: (plugin.manifest.android?.manifestEntries ?? []).map((entry) => ({
      type: entry.type,
      name: entry.name,
      exported: entry.exported,
    })),
    entitlements: plugin.manifest.ios?.entitlements ?? {},
    infoPlist: plugin.manifest.ios?.infoPlist ?? {},
    metaData: (plugin.manifest.android?.metaData ?? []).map((m) => m.name),
    queries: plugin.manifest.android?.queries ?? { packages: [], intents: [] },
    resources: {
      android: [...new Set(collectAndroidResources(join(plugin.packageDir, "resources", "android")).map((r) => r.key))],
      ios: collectIosResources(join(plugin.packageDir, "resources", "ios")).map((key) =>
        key.replace(/^(asset|file):/, ""),
      ),
    },
    privacyManifest: hasPrivacyManifest(plugin),
    appHooks: {
      android: supportsPlatform(plugin, "android")
        ? extractAndroidAppHooks(readPluginKotlinSource(plugin.packageDir))
        : [],
      ios: supportsPlatform(plugin, "ios") ? extractIosAppHooks(readPluginSwiftSource(plugin.packageDir)) : [],
    },
    backgroundTasks: pluginBackgroundTasks(plugin.manifest),
  };
}

/** Whether a plugin ships a readable privacy manifest. */
function hasPrivacyManifest(plugin: DiscoveredPlugin): boolean {
  try {
    return readPluginPrivacyManifest(plugin.packageDir) !== null;
  } catch {
    return false;
  }
}

/**
 * Why plugins' `ios.infoPlist` values or background task identifiers can't be merged, or nothing when they
 * can.
 */
function infoPlistConflicts(plugins: DiscoveredPlugin[], overrides: Record<string, PlistValue | null> = {}): string[] {
  let keys;
  try {
    keys = mergeIosInfoPlistKeys(plugins, overrides);
  } catch (error) {
    return [(error as Error).message];
  }
  return collectBackgroundTasks(plugins, keys).errors;
}

/** Audits the plugins declared in `wefter.config.json`. */
export async function audit(projectDir: string): Promise<AuditResult> {
  const config = loadWefterConfig(projectDir);
  const pluginsDir = pluginsDirPath(projectDir, config);

  const plugins = resolveRegisteredPlugins(pluginsDir, config.plugins);
  const unresolved = unresolvedRegisteredPlugins(pluginsDir, config.plugins);
  const permissionViolations = auditPluginPermissions(plugins);
  const lockDrift = checkLockDrift(projectDir, plugins);
  const gradleMerge = computeGradleMerge(
    plugins.filter((p) => supportsPlatform(p, "android")),
    config.android?.platformVersions,
  );
  const gradleConflicts = gradleMerge.conflicts;
  const compatibility = checkPluginCompatibility(plugins, CLI_VERSION);
  const collisions = (["android", "ios"] as const).flatMap((platform) =>
    findNativeSourceCollisions(
      plugins.filter((p) => supportsPlatform(p, platform)),
      platform,
    ),
  );

  const androidPlugins = plugins.filter((p) => supportsPlatform(p, "android"));
  const iosPlugins = plugins.filter((p) => supportsPlatform(p, "ios"));
  const resourceClashes = [
    ...findAndroidResourceClashes(androidPlugins, join(shellTemplatePath(), "app/src/main/res")),
    ...findIosResourceClashes(iosPlugins, join(iosShellTemplatePath(), "WefterBridge")),
  ];

  const exportedComponentWarnings: string[] = [];
  const requiredConfigKeys = new Set<string>();
  for (const plugin of plugins) {
    for (const entry of plugin.manifest.android?.manifestEntries ?? []) {
      if (entry.exported) {
        exportedComponentWarnings.push(
          `${plugin.manifest.name}: declares an exported ${entry.type} (${entry.name}) — reachable from outside the app.`,
        );
      }
    }
    for (const key of extractRequiredPluginConfigKeys(plugin.manifest)) {
      if (config.pluginConfig[key] === undefined) requiredConfigKeys.add(key);
    }
  }

  const described = plugins.map(describePlugin);
  return {
    plugins: described,
    launchHooks: described
      .filter((p) => [...p.appHooks.android, ...p.appHooks.ios].some((hook) => LAUNCH_HOOKS.has(hook)))
      .map((p) => p.name),
    unresolvedRegisteredPlugins: unresolved,
    permissionViolations,
    lockDrift,
    gradleConflicts,
    exportedComponentWarnings,
    requiredConfigKeys: [...requiredConfigKeys],
    compatibilityErrors: [
      ...compatibility.errors,
      ...collisions,
      ...resourceClashes,
      ...infoPlistConflicts(iosPlugins, config.ios?.infoPlist),
      ...gradleMerge.errors,
      ...findBinaryClashes(androidPlugins, iosPlugins),
    ],
    binaryWarnings: plugins.flatMap((plugin) =>
      (["android", "ios"] as const).flatMap((platform) =>
        pluginBinaries(plugin, platform)
          .filter((binary) => binary.sha256 === undefined)
          .map(
            (binary) =>
              `${plugin.manifest.name}: ships ${binary.path} without a "sha256", so sync can't tell if the file changed.`,
          ),
      ),
    ),
    repositoryWarnings: collectMavenRepositories(androidPlugins).map(
      (repository) =>
        `${repository.pluginNames.join(", ")}: ${repository.pluginNames.length === 1 ? "adds" : "add"} the Maven repository ${repository.url}. ` +
        `Every dependency can now come from it: check you trust it.`,
    ),
    compatibilityWarnings: compatibility.warnings,
    entitlementApprovalWarnings: plugins.flatMap((plugin) =>
      Object.keys(plugin.manifest.ios?.entitlements ?? {})
        .filter(needsAppleApproval)
        .map(
          (key) =>
            `${plugin.manifest.name}: asks for "${key}", which Apple must approve for your App ID before you can sign the app.`,
        ),
    ),
  };
}
