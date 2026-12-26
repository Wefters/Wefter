/**
 * `wefter sync`: regenerates the native projects from `wefter.config.json`, the installed plugins and the
 * built web app. Run it after changing the config, adding or updating a plugin, or rebuilding the web app.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  auditPluginPermissions,
  checkPluginCompatibility,
  computeGradleMerge,
  copyAndroidNativeSource,
  copyIosNativeSource,
  copyWebAssets,
  generateNativeDependenciesPackage,
  generateRegistryKotlin,
  generateRegistrySwift,
  injectEnvironmentConfig,
  injectSplashConfig,
  mergeGradleDeps,
  mergeInfoPlist,
  mergeIosEntitlements,
  mergeManifestEntries,
  needsAppleApproval,
  mergePermissions,
  mergeProguardRules,
  findNativeSourceCollisions,
  supportsPlatform,
  validatePluginDirectory,
  mergeApplicationExtras,
  mergeIosInfoPlistKeys,
  writeIosInfoPlistKeys,
  copyAndroidPluginResources,
  copyIosPluginResources,
  findAndroidResourceClashes,
  findIosResourceClashes,
  injectAndroidResourceDirs,
  hasPluginResources,
  parsePlist,
  writeMergedPrivacyManifest,
  copyAndroidAars,
  copyIosXcframeworks,
  findBinaryClashes,
  mergeMavenRepositories,
  type MergedRepository,
  type IosEntitlements,
  type IosInfoPlistKeys,
  type MergedApplicationExtras,
  type MergedManifestEntry,
  type PrivacyManifestSource,
  type PluginExtraction,
  type PluginExtractionSwift,
  collectBackgroundTasks,
  LAUNCH_HOOKS,
  type BackgroundTask,
  type DiscoveredPlugin,
} from "@wefterjs/registry-codegen";
import {
  androidAppModuleDir,
  androidBuildGradlePath,
  androidColorsPath,
  androidGeneratedRegistryPath,
  androidManifestPath,
  androidNamespace,
  androidPluginSourceDir,
  androidProguardRulesPath,
  androidProjectRootDir,
  androidResDir,
  androidWebAssetsDir,
  iosAppDir,
  iosBuildConfigPath,
  iosBundleId,
  iosGeneratedRegistryPath,
  iosInfoPlistPath,
  iosLaunchScreenStoryboardPath,
  iosNativeDependenciesPackagePath,
  iosPluginSourceDir,
  iosProjectRootDir,
  iosWebAssetsDir,
  iosXcconfigPath,
  iosConfigDir,
  isEjected,
  loadWefterConfig,
  pluginsDirPath,
} from "../config/project-paths.js";
import { runTransactionalSync } from "../utils/transactional-sync.js";
import { CLI_VERSION } from "../internal/version.js";
import { resetDevServerUrl } from "../native/inject-dev-server.js";
import { resetDevServerUrlIos, resetNetworkSecurityExceptionsIos } from "../native/inject-dev-server-ios.js";
import { injectNamespace, weaveAndroidNamespace } from "../native/namespace.js";
import { injectEnvironmentConfigIos } from "../native/inject-environment-ios.js";
import { injectSplashConfigIos } from "../native/inject-splash-config-ios.js";
import { generateAndroidIcons } from "../native/icon-generator.js";
import { generateNotificationIcon, notificationPermissions } from "../native/notification-icon.js";
import { generateIosIcons } from "../native/icon-generator-ios.js";
import { generateSplash } from "../native/splash-generator.js";
import { resolveSplash, SPLASH_DEFAULTS } from "../native/resolve-splash.js";
import { resolveLaunchBackground } from "../native/resolve-launch-background.js";
import { injectLaunchBackgroundAndroid } from "../native/inject-launch-background.js";
import {
  injectLaunchBackgroundBuildConfigIos,
  injectLaunchBackgroundIos,
} from "../native/inject-launch-background-ios.js";
import { injectOrientationAndroid, injectOrientationIos } from "../native/inject-orientation.js";
import { injectKeyboardConfigIos } from "../native/inject-keyboard-ios.js";
import {
  describeSystemUI,
  injectSystemUIAndroid,
  injectSystemUIIos,
  resolveSystemUI,
} from "../native/inject-system-ui.js";
import {
  androidFlavorManifestPath,
  injectDeepLinksAndroid,
  injectDeepLinksIos,
  iosEntitlementsPath,
} from "../native/inject-deep-links.js";
import { resolveDeepLinks, type ResolvedDeepLinks } from "../config/deep-links.js";
import { deepLinkEntitlements, injectEntitlementsIos, withPushEnvironment } from "../native/inject-entitlements.js";
import { androidAppPermissions, iosAppUsageDescriptions } from "../config/app-permissions.js";
import { shellTemplatePath, iosShellTemplatePath } from "../native/shell-template.js";
import { resolveRegisteredPlugins, unresolvedRegisteredPlugins } from "../plugins/registry.js";
import {
  CAPABILITY_LOCKFILE,
  currentCapabilities,
  findNewCapabilities,
  formatNewCapabilities,
  readCapabilityLock,
  writeCapabilityLock,
  type NewCapabilities,
} from "../plugins/capability-lock.js";
import { checkLockDrift, writeLockfile } from "../plugins/lockfile.js";
import { writeSyncMarker } from "../plugins/sync-freshness.js";
import { runHook } from "../hooks/run-hook.js";
import { resolveAppVersion } from "../app-build/app-version.js";
import { injectVersionAndroid, injectVersionIos } from "../native/inject-version.js";
import { injectExportComplianceIos } from "../native/inject-export-compliance-ios.js";
import { iosSharedXcconfigPath, iosXcodeProjectPath } from "../config/project-paths.js";
import { ensureAndroidFlavors, ensureIosConfigurations } from "../native/inject-environments.js";

import { injectFramesAndroid, injectFramesIos, framesWarnings, resolveFrames } from "../native/inject-frames.js";
import {
  injectLocalizationAndroid,
  injectLocalizationIos,
  resolveMessages,
  writeMessagesAndroid,
  writeMessagesIos,
} from "../native/inject-localization.js";
import {
  checkNativeFiles,
  copyNativeFilesAndroid,
  copyNativeFilesIos,
  injectGradlePlugins,
  resolveGradlePlugins,
} from "../native/native-files.js";
import { shellMessagesDir } from "../native/shell-template.js";
import { BACKGROUND_BUNDLE_FILE, bundleBackgroundScript } from "../native/background-bundle.js";

/** Everything a sync added or changed, for the summary. */
export interface SyncResult {
  plugins: string[];
  unresolvedRegisteredPlugins: string[];
  outFile: string;
  pluginSourceDir: string;
  gradleDepsAdded: string[];
  gradleConflicts: string[];
  permissionsAdded: string[];
  manifestEntriesAdded: MergedManifestEntry[];
  proguardRulesAdded: string[];
  webAssetsDir: string;
  environments: string[];
  deepLinks: Record<string, ResolvedDeepLinks>;
  /** Each environment's iOS entitlements: Universal Links domains, plugins' and the app's overrides. */
  iosEntitlements: Record<string, IosEntitlements>;
  /** Application-level `<meta-data>` and `<queries>` written to `AndroidManifest.xml`. */
  androidApplicationExtras: MergedApplicationExtras;
  /** `Info.plist` keys from plugins' and the app's `ios.infoPlist`. */
  iosInfoPlistKeys: IosInfoPlistKeys;
  /** Plugins whose `resources/` were copied in, per platform. */
  pluginResources: { android: string[]; ios: string[] };
  /** Plugins (and "the app") whose privacy manifests were merged into the app's. */
  privacyManifestSources: string[];
  /** Plugins' extra Maven repositories written to `settings.gradle.kts`. */
  mavenRepositories: MergedRepository[];
  /** Plugins' prebuilt libraries linked in: `.aar` paths in the app module, `.xcframework` target names. */
  binaries: { android: string[]; ios: string[] };
  /** Plugins that run code outside the app's screen: at launch, and in iOS background tasks. */
  appHooks: AppHooksSummary;
  /** Capabilities accepted in this sync that the capability lockfile didn't list, by plugin. */
  newCapabilities: NewCapabilities;
  /** Whether this sync created `wefter.capabilities.lock.json`, recording every plugin's capabilities. */
  capabilityLockCreated: boolean;

  iosOutFile: string;
  iosPluginSourceDir: string;
  iosPluginsWithNativeSource: string[];
  iosPermissionsAdded: Record<string, string>;
  iosWebAssetsDir: string;
  /** The app's languages, English first. */
  languages: string[];
  /** The system bars, gestures, sound and text settings that differ from an ordinary app, or `null`. */
  systemUI: string | null;
  /**
   * Problems with plugin compatibility, `frames`, `localization` and plugins' Gradle plugins that don't stop
   * the sync.
   */
  warnings: string[];
}

/**
 * A warning per entitlement Apple must approve before the app can be signed with it, naming the
 * environments that use it.
 */
function entitlementApprovalWarnings(byEnv: Record<string, IosEntitlements>): string[] {
  // HealthKit, CarPlay and friends need Apple's blessing, and Apple takes its sweet fucking time.
  // So we tell people now, not the night before launch.
  const envsByKey = new Map<string, string[]>();
  for (const [env, entitlements] of Object.entries(byEnv)) {
    for (const key of Object.keys(entitlements).filter(needsAppleApproval)) {
      envsByKey.set(key, [...(envsByKey.get(key) ?? []), env]);
    }
  }
  return [...envsByKey].map(
    ([key, envs]) =>
      `iOS entitlement "${key}" (${envs.join(", ")}) needs Apple's approval: request it for the App ID in ` +
      `your Apple Developer account before signing.`,
  );
}

/** The app's own privacy manifest from `ios.privacyManifest`, if it sets one. */
function appPrivacyManifest(projectDir: string, path: string | undefined): PrivacyManifestSource[] {
  if (path === undefined) return [];
  const file = resolve(projectDir, path);
  if (!existsSync(file)) {
    throw new Error(`wefter.config.json's "ios.privacyManifest" points to ${path}, which doesn't exist.`);
  }
  let problem: string;
  try {
    return [{ source: "the app", manifest: parsePlist(readFileSync(file, "utf-8")) }];
  } catch (error) {
    problem = (error as Error).message;
  }
  throw new Error(`wefter.config.json's "ios.privacyManifest" (${path}): ${problem}`);
}

/** Build caches kept when the native project is regenerated, so rebuilds stay incremental. */
const PRESERVED_DIR_NAMES = new Set(["build", ".gradle"]);

/** Empties `dir`, keeping build cache folders. */
function removePreservingBuildDirs(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && PRESERVED_DIR_NAMES.has(entry.name)) continue;
    const entryPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      removePreservingBuildDirs(entryPath);
      if (readdirSync(entryPath).length === 0) {
        rmSync(entryPath, { recursive: true, force: true });
      }
    } else {
      rmSync(entryPath, { force: true });
    }
  }
}

/** Replaces the generated Android project with a fresh copy of the template. */
function recreateNativeShell(projectDir: string): void {
  const root = androidProjectRootDir(projectDir);
  removePreservingBuildDirs(root);
  cpSync(shellTemplatePath(), root, {
    recursive: true,
    filter: (src) => !/[\\/](build|\.gradle)([\\/]|$)/.test(src),
  });
}

/** Replaces the generated iOS project with a fresh copy of the template. */
function recreateIosNativeShell(projectDir: string): void {
  const root = iosProjectRootDir(projectDir);
  removePreservingBuildDirs(root);
  cpSync(iosShellTemplatePath(), root, {
    recursive: true,
    filter: (src) => !/[\\/]build([\\/]|$)/.test(src),
  });
}

/**
 * Options for {@link sync}.
 *
 * - `requireWebAssets`: fail when the web app has not been built (default `true`).
 * - `updateLock`: accept plugin version changes and update the lockfile.
 */
export interface SyncOptions {
  requireWebAssets?: boolean;
  updateLock?: boolean;
  /** Accept capabilities plugins ask for that `wefter.capabilities.lock.json` doesn't list yet. */
  acceptCapabilities?: boolean;
  /**
   * Asked when plugins ask for new capabilities and `acceptCapabilities` isn't set; resolve `true` to
   * accept them. Without it, sync fails on new capabilities.
   */
  confirmCapabilities?: (added: NewCapabilities) => Promise<boolean>;
}

/**
 * Checks plugins' capabilities against `wefter.capabilities.lock.json`, before anything is written.
 *
 * @returns The capabilities to record, the new ones, and whether there was no lockfile (a first sync
 * records everything).
 * @throws {Error} When there are new capabilities and nobody accepted them.
 */
async function checkCapabilities(
  projectDir: string,
  plugins: DiscoveredPlugin[],
  options: SyncOptions,
): Promise<{ current: Record<string, string[]>; added: NewCapabilities; created: boolean }> {
  // A plugin update that quietly asks for more is a sneaky little shit until proven otherwise. So we ask.
  const current = currentCapabilities(plugins);
  const lock = readCapabilityLock(projectDir);
  if (lock === null) return { current, added: {}, created: true };
  const added = findNewCapabilities(current, lock);
  if (Object.keys(added).length === 0 || options.acceptCapabilities) return { current, added, created: false };
  if (options.confirmCapabilities && (await options.confirmCapabilities(added))) {
    return { current, added, created: false };
  }
  throw new Error(
    `Plugins ask for capabilities ${CAPABILITY_LOCKFILE} doesn't list:\n${formatNewCapabilities(added)}\n` +
      `Review them, then run \`wefter sync --accept-capabilities\` to accept them (and commit the lockfile).`,
  );
}

/** Which plugins run code outside the app's screen, for the sync result and warnings. */
export interface AppHooksSummary {
  /** Plugins with a launch hook, per platform, in plugin order. */
  launch: { android: string[]; ios: string[] };
  /** Plugins with any app lifecycle hook (launch, memory, push, background), per platform. */
  any: { android: string[]; ios: string[] };
  /** The iOS background tasks registered at launch. */
  backgroundTasks: BackgroundTask[];
}

/** Summarises the app lifecycle hooks found in each plugin's source. */
function describeAppHooks(
  androidPlugins: DiscoveredPlugin[],
  iosPlugins: DiscoveredPlugin[],
  extraction: Map<string, PluginExtraction>,
  iosExtraction: Map<string, PluginExtractionSwift>,
  backgroundTasks: BackgroundTask[],
): AppHooksSummary {
  const hooksOf = (plugins: DiscoveredPlugin[], found: Map<string, { appHooks?: string[] }>) =>
    plugins.map((p) => ({ name: p.manifest.name, hooks: found.get(p.manifest.name)?.appHooks ?? [] }));
  const android = hooksOf(androidPlugins, extraction);
  const ios = hooksOf(iosPlugins, iosExtraction);
  const withLaunch = (list: typeof android) =>
    list.filter((p) => p.hooks.some((h) => LAUNCH_HOOKS.has(h))).map((p) => p.name);
  const withAny = (list: typeof android) => list.filter((p) => p.hooks.length > 0).map((p) => p.name);
  return {
    launch: { android: withLaunch(android), ios: withLaunch(ios) },
    any: { android: withAny(android), ios: withAny(ios) },
    backgroundTasks,
  };
}

/**
 * Warnings for an ejected project made from a template older than app lifecycle hooks: sync doesn't
 * update its `AndroidManifest.xml`, `WefterApplication.kt` or `PluginHost.swift`, so the hooks of its
 * plugins would never run (or, on iOS, not compile).
 */
function ejectedAppHookWarnings(manifestPath: string, iosAppDirPath: string, hooks: AppHooksSummary): string[] {
  // Ejected projects wanted freedom. Now they own the mess. All we can do is point at it and say "well, shit".
  const warnings: string[] = [];
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf-8") : "");
  if (hooks.any.android.length > 0 && !/android:name="[\w.]*WefterApplication"/.test(read(manifestPath))) {
    warnings.push(
      `${hooks.any.android.map((n) => `"${n}"`).join(", ")} declare Android app lifecycle hooks, but this ` +
        `ejected project has no WefterApplication, so they never run. Copy WefterApplication.kt from the ` +
        `Android template and set android:name=".WefterApplication" on <application>.`,
    );
  }
  const iosUsesHooks = hooks.any.ios.length > 0 || hooks.backgroundTasks.length > 0;
  if (iosUsesHooks && !read(join(iosAppDirPath, "PluginHost.swift")).includes("GeneratedRegistry.pluginTypes")) {
    const names = [...new Set([...hooks.any.ios, ...hooks.backgroundTasks.map((t) => t.plugin)])];
    warnings.push(
      `${names.map((n) => `"${n}"`).join(", ")} use iOS app lifecycle hooks, but this ejected project's ` +
        `PluginHost.swift, WefterPlugin.swift and AppDelegate.swift predate them. Copy them from the iOS template.`,
    );
  }
  return warnings;
}

/**
 * Warnings for an ejected project made before `BackgroundBridge`, which background jobs call plugins
 * through: the plugins that use it don't compile without it.
 */
function ejectedBackgroundWarnings(androidDir: string, iosDir: string, plugins: DiscoveredPlugin[]): string[] {
  const users = plugins
    .map((p) => p.manifest.name)
    .filter((n) => ["background", "notifications", "push-notification"].includes(n));
  if (users.length === 0) return [];
  const missing = [join(androidDir, "BackgroundBridge.kt"), join(iosDir, "BackgroundBridge.swift")]
    .filter((file) => !existsSync(file))
    .map((file) => basename(file));
  if (missing.length === 0) return [];
  return [
    `${users.map((n) => `"${n}"`).join(", ")} ${users.length === 1 ? "needs" : "need"} ${missing.join(" and ")}, which this ejected project doesn't have. Copy ` +
      `${missing.length === 1 ? "it" : "them"} from the templates (add the Swift file to the Xcode project).`,
  ];
}

/**
 * Syncs the native projects.
 *
 * 1. Loads and validates the declared plugins, checks they work with this CLI and with each other (format
 *    version, `wefter` range, unique bridge names, no clashing native files or types), and checks them
 *    against the lockfile.
 * 2. Regenerates both native projects from the templates (ejected projects are updated in place).
 * 3. Copies the web app, plugin sources and splash screen in, and resets dev server settings.
 * 4. Copies plugin resources and prebuilt libraries in, and merges plugin dependencies (with platforms and
 *    Maven repositories), permissions, components, application
 *    meta-data, queries, Info.plist keys, privacy manifests and ProGuard rules.
 * 5. Applies environments (adding native setups for ones beyond development and production), icons, splash, launch background, version, export compliance, orientation,
 *    deep link schemes and iOS entitlements (Universal Links, plugins' and the app's overrides).
 * 6. Bundles the background script, generates the plugin registries and writes the lockfile and sync marker.
 *
 * The `wefter:sync` hooks run before and after. In an ejected project the changed files are restored if
 * anything fails.
 *
 * @throws {Error} When a plugin is invalid, needs another CLI version, clashes with another plugin or is
 * missing a permission, plugin versions drifted, or the web app has not been built.
 */
export async function sync(projectDir: string, options: SyncOptions = {}): Promise<SyncResult> {
  await runHook(projectDir, "sync", "before");

  const requireWebAssets = options.requireWebAssets ?? true;
  const config = loadWefterConfig(projectDir);
  const ejected = isEjected(projectDir);
  const namespace = androidNamespace(config);

  const outFile = androidGeneratedRegistryPath(projectDir, config);
  const pluginSourceDir = androidPluginSourceDir(projectDir, config);
  const buildGradlePath = androidBuildGradlePath(projectDir);
  const manifestPath = androidManifestPath(projectDir);
  const webAssetsDir = androidWebAssetsDir(projectDir);
  const proguardRulesPath = androidProguardRulesPath(projectDir);
  const resDir = androidResDir(projectDir);

  const iosOutFile = iosGeneratedRegistryPath(projectDir);
  const iosPluginSourceDirPath = iosPluginSourceDir(projectDir);
  const iosBuildConfigPathVar = iosBuildConfigPath(projectDir);
  const iosInfoPlistPathVar = iosInfoPlistPath(projectDir);
  const iosWebAssetsDirPath = iosWebAssetsDir(projectDir);
  const iosNativeDependenciesPackagePathVar = iosNativeDependenciesPackagePath(projectDir);
  const iosAppIconSetDir = join(iosAppDir(projectDir), "Assets.xcassets/AppIcon.appiconset");
  const iosPbxprojPath = join(iosXcodeProjectPath(projectDir), "project.pbxproj");
  const androidPluginResourcesDir = join(androidAppModuleDir(projectDir), "src/main/res-plugins");
  const iosPluginResourcesDir = join(iosAppDir(projectDir), "Resources", "Plugins");
  const iosPrivacyManifestPath = join(iosAppDir(projectDir), "PrivacyInfo.xcprivacy");

  /** The sync itself; wrapped in a transaction for ejected projects. */
  const doSync = async (): Promise<SyncResult> => {
    const pluginsDir = pluginsDirPath(projectDir, config);

    const plugins = resolveRegisteredPlugins(pluginsDir, config.plugins);
    const unresolved = unresolvedRegisteredPlugins(pluginsDir, config.plugins);

    const compatibility = checkPluginCompatibility(plugins, CLI_VERSION);
    if (compatibility.errors.length > 0) {
      throw new Error(`Plugin compatibility check failed:\n${compatibility.errors.map((e) => `  - ${e}`).join("\n")}`);
    }

    const permissionViolations = auditPluginPermissions(plugins);
    if (permissionViolations.length > 0) {
      throw new Error(`Plugin permission audit failed:\n${permissionViolations.map((v) => `  - ${v}`).join("\n")}`);
    }

    const drift = checkLockDrift(projectDir, plugins);
    if (drift.length > 0 && !options.updateLock) {
      throw new Error(
        `Plugin version drift detected against wefter.lock.json:\n${drift.map((d) => `  - ${d}`).join("\n")}\n` +
          `Run \`wefter sync --update-lock\` if this is expected.`,
      );
    }

    const extraction = new Map<string, PluginExtraction>();
    const iosExtraction = new Map<string, PluginExtractionSwift>();
    for (const plugin of plugins) {
      const validation = validatePluginDirectory(plugin.packageDir);
      if (!validation.valid) {
        throw new Error(`Plugin "${plugin.manifest.name}":\n${validation.issues.map((i) => `  - ${i}`).join("\n")}`);
      }
      if (validation.extraction) extraction.set(plugin.manifest.name, validation.extraction);
      if (validation.iosExtraction) iosExtraction.set(plugin.manifest.name, validation.iosExtraction);
    }
    const capabilities = await checkCapabilities(projectDir, plugins, options);

    const androidPlugins = plugins.filter((p) => supportsPlatform(p, "android"));
    const iosPlugins = plugins.filter((p) => supportsPlatform(p, "ios"));
    const collisions = [
      ...findNativeSourceCollisions(androidPlugins, "android"),
      ...findNativeSourceCollisions(iosPlugins, "ios"),
    ];
    const resourceClashes = [
      ...findAndroidResourceClashes(androidPlugins, ejected ? resDir : join(shellTemplatePath(), "app/src/main/res")),
      ...findIosResourceClashes(
        iosPlugins,
        ejected ? iosAppDir(projectDir) : join(iosShellTemplatePath(), "WefterBridge"),
      ),
    ];
    if (collisions.length > 0 || resourceClashes.length > 0) {
      throw new Error(
        `Plugins clash with each other:\n${[...collisions, ...resourceClashes].map((c) => `  - ${c}`).join("\n")}`,
      );
    }
    const binaryClashes = findBinaryClashes(androidPlugins, iosPlugins);
    if (binaryClashes.length > 0) {
      throw new Error(`Plugins clash with each other:\n${binaryClashes.map((c) => `  - ${c}`).join("\n")}`);
    }
    const platformPins = config.android?.platformVersions ?? {};
    const gradleMerge = computeGradleMerge(androidPlugins, platformPins);
    if (gradleMerge.errors.length > 0) {
      throw new Error(`Gradle dependencies can't be merged:\n${gradleMerge.errors.map((e) => `  - ${e}`).join("\n")}`);
    }
    const iosInfoPlistKeys = mergeIosInfoPlistKeys(iosPlugins, config.ios?.infoPlist);
    const backgroundTasks = collectBackgroundTasks(iosPlugins, iosInfoPlistKeys);
    if (backgroundTasks.errors.length > 0) {
      throw new Error(`Plugins clash with each other:\n${backgroundTasks.errors.map((e) => `  - ${e}`).join("\n")}`);
    }
    const appHooks = describeAppHooks(androidPlugins, iosPlugins, extraction, iosExtraction, backgroundTasks.tasks);
    const appPrivacy = appPrivacyManifest(projectDir, config.ios?.privacyManifest);

    const deepLinks = Object.fromEntries(
      Object.keys(config.environments).map((env) => [env, resolveDeepLinks(config, env)]),
    );
    const iosEntitlements: Record<string, IosEntitlements> = Object.fromEntries(
      Object.entries(config.environments).map(([env, values]) => [
        env,
        withPushEnvironment(
          mergeIosEntitlements(iosPlugins, deepLinkEntitlements(deepLinks[env].domains), {
            ...config.ios?.entitlements,
            ...values.ios?.entitlements,
          }),
          { ...config.ios?.entitlements, ...values.ios?.entitlements },
        ),
      ]),
    );
    checkNativeFiles(projectDir, config, plugins);

    if (!ejected) {
      recreateNativeShell(projectDir);
      injectNamespace(buildGradlePath, namespace);
      weaveAndroidNamespace(androidAppModuleDir(projectDir), namespace);

      recreateIosNativeShell(projectDir);
    }

    if (requireWebAssets || existsSync(join(projectDir, config.webDir))) {
      copyWebAssets(projectDir, config.webDir, webAssetsDir);
      copyWebAssets(projectDir, config.webDir, iosWebAssetsDirPath);
    } else {
      rmSync(webAssetsDir, { recursive: true, force: true });
      mkdirSync(webAssetsDir, { recursive: true });
      rmSync(iosWebAssetsDirPath, { recursive: true, force: true });
      mkdirSync(iosWebAssetsDirPath, { recursive: true });
    }
    resetDevServerUrl(buildGradlePath);
    resetDevServerUrlIos(iosBuildConfigPathVar);
    resetNetworkSecurityExceptionsIos(iosInfoPlistPathVar);

    copyAndroidNativeSource(androidPlugins, pluginSourceDir, namespace);
    const iosPluginsWithNativeSource = copyIosNativeSource(iosPlugins, iosPluginSourceDirPath);
    const androidResourceDirs = copyAndroidPluginResources(
      androidPlugins,
      androidPluginResourcesDir,
      androidAppModuleDir(projectDir),
    );
    injectAndroidResourceDirs(buildGradlePath, androidResourceDirs);
    const iosPluginsWithResources = copyIosPluginResources(iosPlugins, iosPluginResourcesDir);
    const privacyManifestSources = writeMergedPrivacyManifest(iosPlugins, iosPrivacyManifestPath, appPrivacy);

    const aarPaths = copyAndroidAars(androidPlugins, androidAppModuleDir(projectDir));
    const gradleDepsAdded = mergeGradleDeps(androidPlugins, buildGradlePath, { platformPins, aarPaths });
    const gradleConflicts = gradleMerge.conflicts;
    const mavenRepositories = mergeMavenRepositories(
      androidPlugins,
      join(androidProjectRootDir(projectDir), "settings.gradle.kts"),
      config.android?.repositoryCredentials,
    );
    const xcframeworks = copyIosXcframeworks(iosPlugins, dirname(iosNativeDependenciesPackagePathVar));
    const nativeDependenciesPackage = generateNativeDependenciesPackage(iosPlugins, xcframeworks);
    writeFileSync(iosNativeDependenciesPackagePathVar, nativeDependenciesPackage + "\n", "utf-8");

    const permissionsAdded = mergePermissions(androidPlugins, manifestPath, [
      ...androidAppPermissions(config.permissions),
      ...notificationPermissions(config.notifications),
    ]);
    const manifestEntriesAdded = mergeManifestEntries(androidPlugins, manifestPath, config.pluginConfig);
    const androidApplicationExtras = mergeApplicationExtras(
      androidPlugins,
      manifestPath,
      config.pluginConfig,
      config.android?.metaData,
    );
    const proguardRulesAdded = mergeProguardRules(androidPlugins, proguardRulesPath);
    const iosPermissionsAdded = mergeInfoPlist(
      iosPlugins,
      iosInfoPlistPathVar,
      iosAppUsageDescriptions(config.permissions),
    );
    writeIosInfoPlistKeys(iosInfoPlistPathVar, iosInfoPlistKeys);

    const envNames = Object.keys(config.environments);
    ensureAndroidFlavors(buildGradlePath, envNames);
    if (existsSync(iosPbxprojPath)) ensureIosConfigurations(iosPbxprojPath, iosConfigDir(projectDir), envNames);

    for (const [env, values] of Object.entries(config.environments)) {
      injectEnvironmentConfig(buildGradlePath, env, values);

      injectEnvironmentConfigIos(iosXcconfigPath(projectDir, `Environment-${env}`), {
        bundleId: iosBundleId(config, env),
        appName: values.appName,
        environment: env,
      });
    }

    if (config.icon) {
      await generateAndroidIcons(projectDir, config.icon, resDir);
      await generateIosIcons(projectDir, config.icon, iosAppIconSetDir);
    }

    const notificationWarnings = await generateNotificationIcon(
      projectDir,
      config.notifications,
      resDir,
      androidPlugins.some((p) => p.manifest.name === "notifications"),
    );

    const resolvedSplash = resolveSplash(config);
    generateSplash(projectDir, resolvedSplash, webAssetsDir);
    generateSplash(projectDir, resolvedSplash, iosWebAssetsDirPath);
    const splashConfigValues = {
      enabled: resolvedSplash.enabled,
      minDuration: resolvedSplash.enabled ? resolvedSplash.minDuration : SPLASH_DEFAULTS.minDuration,
      maxDuration: resolvedSplash.enabled ? resolvedSplash.maxDuration : SPLASH_DEFAULTS.maxDuration,
      dismissOn: resolvedSplash.enabled ? resolvedSplash.dismissOn : SPLASH_DEFAULTS.dismissOn,
      transition: resolvedSplash.enabled ? resolvedSplash.transition : SPLASH_DEFAULTS.transition,
    };
    injectSplashConfig(buildGradlePath, splashConfigValues);
    injectSplashConfigIos(iosBuildConfigPathVar, splashConfigValues);

    const launchBackground = resolveLaunchBackground(config, projectDir);
    injectLaunchBackgroundAndroid(androidColorsPath(projectDir), launchBackground);
    injectLaunchBackgroundIos(iosLaunchScreenStoryboardPath(projectDir), launchBackground);
    injectLaunchBackgroundBuildConfigIos(iosBuildConfigPathVar, launchBackground);

    const appVersion = resolveAppVersion(projectDir, config);
    injectVersionAndroid(buildGradlePath, appVersion);
    injectVersionIos(iosSharedXcconfigPath(projectDir), iosInfoPlistPathVar, appVersion);
    injectExportComplianceIos(iosInfoPlistPathVar, config.build.ios.usesNonExemptEncryption);

    injectOrientationAndroid(manifestPath, buildGradlePath, config.orientation ?? "portrait");
    injectOrientationIos(iosInfoPlistPathVar, iosBuildConfigPathVar, config.orientation ?? "portrait");
    injectKeyboardConfigIos(iosBuildConfigPathVar, config.keyboard?.accessoryBar ?? false);

    const systemUI = resolveSystemUI(config);
    injectSystemUIAndroid(buildGradlePath, systemUI, manifestPath);
    injectSystemUIIos(iosBuildConfigPathVar, iosInfoPlistPathVar, systemUI);

    const frames = resolveFrames(config.frames);
    injectFramesAndroid(buildGradlePath, frames);
    injectFramesIos(iosBuildConfigPathVar, frames);

    const iosResourcesDir = join(iosAppDir(projectDir), "Resources");
    const messages = resolveMessages(
      shellMessagesDir(),
      plugins.map((p) => ({ name: p.manifest.name, dir: p.packageDir })),
      config.localization,
    );
    writeMessagesAndroid(dirname(webAssetsDir), messages);
    writeMessagesIos(iosResourcesDir, messages);
    injectLocalizationAndroid(resDir, manifestPath, messages);
    injectLocalizationIos(iosInfoPlistPathVar, iosResourcesDir, messages);

    const backgroundWarnings = await bundleBackgroundScript(
      projectDir,
      config,
      plugins.map((p) => p.manifest.name),
      [join(dirname(webAssetsDir), BACKGROUND_BUNDLE_FILE), join(iosResourcesDir, BACKGROUND_BUNDLE_FILE)],
    );

    copyNativeFilesAndroid(projectDir, config, androidAppModuleDir(projectDir));
    copyNativeFilesIos(projectDir, config, iosResourcesDir);
    const gradlePlugins = resolveGradlePlugins(androidPlugins);
    injectGradlePlugins(
      join(androidProjectRootDir(projectDir), "build.gradle.kts"),
      buildGradlePath,
      gradlePlugins.plugins,
    );

    const warnings = [
      ...compatibility.warnings,
      ...framesWarnings(
        frames,
        plugins.map((p) => p.manifest.name),
      ),
      ...messages.warnings,
      ...backgroundWarnings,
      ...notificationWarnings,
      ...gradlePlugins.conflicts.map((c) => `Gradle plugin version conflict: ${c}`),
      ...entitlementApprovalWarnings(iosEntitlements),
      ...backgroundTasks.skipped.map(
        (t) =>
          `Background task "${t.identifier}" of plugin "${t.plugin}" is not registered: wefter.config.json's ` +
          `"ios.infoPlist" leaves it out of BGTaskSchedulerPermittedIdentifiers.`,
      ),
      ...(ejected ? ejectedAppHookWarnings(manifestPath, iosAppDir(projectDir), appHooks) : []),
      ...(ejected ? ejectedBackgroundWarnings(dirname(outFile), iosAppDir(projectDir), plugins) : []),
    ];

    injectDeepLinksAndroid(androidAppModuleDir(projectDir), deepLinks);
    injectDeepLinksIos(iosInfoPlistPathVar, iosConfigDir(projectDir), deepLinks);
    injectEntitlementsIos(iosInfoPlistPathVar, iosConfigDir(projectDir), iosEntitlements);

    const kotlin = generateRegistryKotlin(androidPlugins, namespace, extraction);
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, kotlin + "\n", "utf-8");

    const swift = generateRegistrySwift(iosPlugins, iosExtraction, backgroundTasks.tasks);
    mkdirSync(dirname(iosOutFile), { recursive: true });
    writeFileSync(iosOutFile, swift + "\n", "utf-8");

    writeLockfile(projectDir, plugins);
    writeCapabilityLock(projectDir, capabilities.current);
    writeSyncMarker(projectDir);

    return {
      plugins: plugins.map((p) => p.manifest.name),
      unresolvedRegisteredPlugins: unresolved,
      outFile,
      pluginSourceDir,
      gradleDepsAdded,
      gradleConflicts,
      permissionsAdded,
      manifestEntriesAdded,
      proguardRulesAdded,
      webAssetsDir,
      environments: Object.keys(config.environments),
      deepLinks,
      iosEntitlements,
      androidApplicationExtras,
      iosInfoPlistKeys,
      pluginResources: {
        android: androidPlugins.filter((p) => hasPluginResources(p.packageDir, "android")).map((p) => p.manifest.name),
        ios: iosPluginsWithResources,
      },
      privacyManifestSources,
      mavenRepositories,
      binaries: { android: aarPaths, ios: xcframeworks.map((t) => t.name) },
      appHooks,
      newCapabilities: capabilities.added,
      capabilityLockCreated: capabilities.created,
      iosOutFile,
      iosPluginSourceDir: iosPluginSourceDirPath,
      iosPluginsWithNativeSource,
      iosPermissionsAdded,
      iosWebAssetsDir: iosWebAssetsDirPath,
      languages: messages.languages,
      systemUI: describeSystemUI(systemUI),
      warnings,
    };
  };

  const result = ejected
    ? await runTransactionalSync(
        [
          outFile,
          pluginSourceDir,
          buildGradlePath,
          manifestPath,
          webAssetsDir,
          proguardRulesPath,
          iosOutFile,
          iosPluginSourceDirPath,
          iosBuildConfigPathVar,
          iosInfoPlistPathVar,
          iosWebAssetsDirPath,
          iosNativeDependenciesPackagePathVar,
          iosConfigDir(projectDir),
          iosSharedXcconfigPath(projectDir),
          iosPbxprojPath,
          resDir,
          androidPluginResourcesDir,
          iosPrivacyManifestPath,
          join(androidAppModuleDir(projectDir), "libs", "plugins"),
          join(androidProjectRootDir(projectDir), "settings.gradle.kts"),
          join(dirname(iosNativeDependenciesPackagePathVar), "Binaries"),
          join(dirname(webAssetsDir), "wefter-messages.json"),
          join(dirname(webAssetsDir), BACKGROUND_BUNDLE_FILE),
          join(iosAppDir(projectDir), "Resources"),
          join(androidProjectRootDir(projectDir), "build.gradle.kts"),
          ...Object.keys(config.environments).flatMap((env) => [
            androidFlavorManifestPath(androidAppModuleDir(projectDir), env),
            iosEntitlementsPath(iosAppDir(projectDir), env),
          ]),
        ],
        doSync,
      )
    : await doSync();

  await runHook(projectDir, "sync", "after");

  return result;
}
