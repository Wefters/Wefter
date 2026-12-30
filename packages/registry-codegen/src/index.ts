/**
 * Public API of `@wefterjs/registry-codegen`: reads plugin manifests and native source, validates them,
 * generates the native plugin registries and merges plugin requirements (permissions, dependencies,
 * manifest entries) into the native projects. Used by the CLI's `sync`, `add` and `plugin validate`.
 */

export {
  PluginManifestSchema,
  LATEST_MANIFEST_VERSION,
  PlatformSchema,
  DoctorCheckSchema,
  BackgroundRunnerSchema,
  type DoctorCheck,
  type BackgroundRunner,
  type Platform,
  type PluginManifest,
  type ManifestEntry,
  type ManifestMetaData,
  type EntitlementValue,
  EntitlementKeySchema,
  EntitlementValueSchema,
  MANIFEST_ENTRY_TYPES,
  FOREGROUND_SERVICE_TYPES,
  type IntentFilter,
  type IntentFilterData,
  InfoPlistKeySchema,
  PlistValueSchema,
  type PlistValue,
  type ManifestQueries,
  type QueryIntent,
  reservedInfoPlistKeyReason,
  normalizeBinaryRef,
  type BinaryRef,
  type GradleDependency,
} from "./schema/plugin-schema.js";
export { scanPlugins, type DiscoveredPlugin } from "./scan-plugins.js";
export { auditPluginPermissions } from "./audit-permissions.js";
export { readPluginKotlinSource } from "./read-kotlin-source.js";
export {
  extractWefterMethods,
  findMalformedWefterMethods,
  extractWefterHooks,
  findMalformedWefterHooks,
  extractDeclaredClassNames,
  type ExtractedMethod,
  type ExtractedHook,
} from "./extract-wefter-plugin.js";
export { auditPluginConsistency } from "./audit-plugin-consistency.js";
export { auditPermissionHandling, permissionApiWarnings } from "./audit-permission-handling.js";
export { i18nWarnings } from "./audit-i18n.js";
export { generateRegistryKotlin, classNameFor, type PluginExtraction } from "./codegen-android.js";
export { copyAndroidNativeSource } from "./copy-native-source.js";
export {
  mergeGradleDeps,
  computeGradleMerge,
  collectMavenRepositories,
  mergeMavenRepositories,
  splitGradleDependencies,
  type GradleMergeResult,
  type MergedRepository,
  type RepositoryCredentials,
} from "./merge-gradle-deps.js";
export {
  binaryChecksum,
  binaryIssues,
  binarySize,
  copyAndroidAars,
  copyIosXcframeworks,
  findBinaryClashes,
  pluginBinaries,
  type PluginBinary,
  type XcframeworkTarget,
} from "./plugin-binaries.js";
export { mergePermissions } from "./merge-permissions.js";
export {
  mergeManifestEntries,
  extractRequiredPluginConfigKeys,
  mergeApplicationExtras,
  type AppMetaDataOverride,
  type MergedApplicationExtras,
  type MergedManifestEntry,
  type MergedMetaData,
} from "./manifest-entries.js";
export { copyWebAssets } from "./copy-web-assets.js";
export { mergeProguardRules } from "./merge-proguard-rules.js";
export { injectEnvironmentConfig, type EnvironmentValues } from "./inject-environment.js";
export { injectSplashConfig, type SplashConfigValues } from "./inject-splash.js";
export {
  checkPluginCompatibility,
  manifestCompatibilityIssues,
  supportedPlatforms,
  supportsPlatform,
  ALL_PLATFORMS,
  type PluginCompatibilityResult,
} from "./plugin-compatibility.js";
export {
  findUnknownManifestKeys,
  describeUnknownManifestKey,
  type UnknownManifestKey,
} from "./unknown-manifest-keys.js";
export {
  findNativeSourceCollisions,
  extractTopLevelTypeNames,
  unprefixedTypeNames,
} from "./native-source-collisions.js";
export { validatePluginDirectory, type PluginValidationResult } from "./validate-plugin.js";

export { readPluginSwiftSource } from "./read-swift-source.js";
export {
  extractWefterMethodsSwift,
  findMalformedWefterMethodsSwift,
  extractWefterHooksSwift,
  findMalformedWefterHooksSwift,
  type ExtractedMethod as ExtractedMethodSwift,
  type ExtractedHook as ExtractedHookSwift,
} from "./extract-wefter-plugin-swift.js";
export { generateRegistrySwift, type PluginExtractionSwift } from "./codegen-ios.js";
export { copyIosNativeSource } from "./copy-native-source-ios.js";
export {
  mergeIosEntitlements,
  needsAppleApproval,
  APPROVAL_REQUIRED_ENTITLEMENTS,
  type IosEntitlements,
} from "./merge-entitlements.js";
export { mergeInfoPlist } from "./merge-info-plist.js";
export {
  mergeIosInfoPlistKeys,
  pluginInfoPlistKeys,
  writeIosInfoPlistKeys,
  type IosInfoPlistKeys,
} from "./merge-info-plist-keys.js";
export {
  ANDROID_APP_HOOKS,
  IOS_APP_HOOKS,
  LAUNCH_HOOKS,
  androidAppHookIssues,
  collectBackgroundTasks,
  extractAndroidAppHooks,
  extractIosAppHooks,
  iosBackgroundHookWarnings,
  pluginBackgroundTasks,
  type AndroidAppHook,
  type BackgroundTask,
  type IosAppHook,
} from "./lifecycle-hooks.js";
export { parsePlist, renderPlistDocument, renderPlistValue } from "./plist.js";
export {
  ANDROID_RESOURCE_TYPES,
  PRIVACY_MANIFEST_FILE,
  collectAndroidResources,
  collectIosResources,
  copyAndroidPluginResources,
  copyIosPluginResources,
  findAndroidResourceClashes,
  findIosResourceClashes,
  hasPluginResources,
  injectAndroidResourceDirs,
  mergePrivacyManifests,
  writeMergedPrivacyManifest,
  readPluginPrivacyManifest,
  type PrivacyManifestSource,
} from "./plugin-resources.js";
export { generateNativeDependenciesPackage } from "./generate-native-dependencies-package.js";
export { pluginCapabilities } from "./plugin-capabilities.js";
export { OFFICIAL_BRIDGE_NAMES, bridgeNameWarning, isOfficialPackage } from "./bridge-names.js";
export { DEPRECATED_APIS, deprecatedApiWarnings, type DeprecatedApi } from "./deprecated-apis.js";
