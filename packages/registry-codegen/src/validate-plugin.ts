import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PluginManifestSchema, type PluginManifest } from "./schema/plugin-schema.js";
import { readPluginKotlinSource } from "./read-kotlin-source.js";
import { readPluginSwiftSource } from "./read-swift-source.js";
import {
  extractDeclaredClassNames,
  extractWefterHooks,
  extractWefterMethods,
  findMalformedWefterHooks,
  findMalformedWefterMethods,
} from "./extract-wefter-plugin.js";
import {
  extractWefterHooksSwift,
  extractWefterMethodsSwift,
  findMalformedWefterHooksSwift,
  findMalformedWefterMethodsSwift,
} from "./extract-wefter-plugin-swift.js";
import { classNameFor } from "./codegen-android.js";
import { auditPluginConsistency } from "./audit-plugin-consistency.js";
import { auditPermissionHandling, permissionApiWarnings } from "./audit-permission-handling.js";
import { i18nWarnings } from "./audit-i18n.js";
import type { PluginExtraction } from "./codegen-android.js";
import type { PluginExtractionSwift } from "./codegen-ios.js";
import { manifestCompatibilityIssues, supportedPlatforms } from "./plugin-compatibility.js";
import { describeUnknownManifestKey, findUnknownManifestKeys } from "./unknown-manifest-keys.js";
import { unprefixedTypeNames } from "./native-source-collisions.js";
import { bridgeNameWarning, isOfficialPackage } from "./bridge-names.js";
import { deprecatedApiWarnings } from "./deprecated-apis.js";
import { binaryIssues, pluginBinaries } from "./plugin-binaries.js";
import {
  androidResourceIssues,
  hasPluginResources,
  privacyManifestIssues,
  unprefixedAndroidResources,
  unprefixedIosResources,
} from "./plugin-resources.js";
import type { Platform } from "./schema/plugin-schema.js";
import {
  androidAppHookIssues,
  extractAndroidAppHooks,
  extractIosAppHooks,
  iosBackgroundHookWarnings,
} from "./lifecycle-hooks.js";

/**
 * Outcome of {@link validatePluginDirectory}. On success it also carries the parsed manifest and the
 * methods and hooks found in each platform's source.
 */
export interface PluginValidationResult {
  valid: boolean;
  issues: string[];
  /** Problems that don't make the plugin unusable, such as missing permission methods or i18n keys. */
  warnings?: string[];
  manifest?: PluginManifest;
  extraction?: PluginExtraction;
  iosExtraction?: PluginExtractionSwift;
}

/** Whether Kotlin source declares `className` as a subclass of `WefterPlugin`. */
function extendsWefterPlugin(source: string, className: string): boolean {
  // Does this class extend WefterPlugin? A compiler would know. We have a regex and blind fucking faith.
  return new RegExp(String.raw`\bclass\s+${className}\b[^{]*?:\s*WefterPlugin\s*\(`).test(source);
}

/** The last segment of a class reference such as `.auth.LoginActivity`. */
function simpleClassName(name: string): string {
  const segments = name.replace(/^\.+/, "").split(".");
  return segments[segments.length - 1];
}

/** Checks that every Android component a plugin declares exists as a declared type in its Kotlin source. */
function validateManifestEntries(manifest: PluginManifest, hasAndroid: boolean, androidSource: string): string[] {
  const entries = manifest.android?.manifestEntries ?? [];
  if (entries.length === 0) return [];

  if (!hasAndroid) {
    return [`plugin.json declares "android.manifestEntries" but this plugin ships no android/ directory.`];
  }

  const declaredClasses = extractDeclaredClassNames(androidSource);
  return entries
    .filter((entry) => entry.name.startsWith("."))
    .filter((entry) => !declaredClasses.includes(simpleClassName(entry.name)))
    .map(
      (entry) =>
        `manifestEntries declares "${entry.name}" but no "class ${simpleClassName(entry.name)}" (or "object ${simpleClassName(entry.name)}") was found in android/ source.`,
    );
}

/** Reports iOS entitlements declared by a plugin that has no iOS source. */
function validateEntitlementsPlatform(manifest: PluginManifest, hasIos: boolean): string[] {
  if (hasIos || Object.keys(manifest.ios?.entitlements ?? {}).length === 0) return [];
  return [`plugin.json declares "ios.entitlements" but this plugin ships no ios/ directory.`];
}

/**
 * Reports Phase 2 fields and resources for a platform the plugin doesn't support, and resource folders that
 * would fail the native build.
 */
function validatePlatformExtras(
  manifest: PluginManifest,
  pluginDir: string,
  hasAndroid: boolean,
  hasIos: boolean,
): string[] {
  const issues: string[] = [];
  const queries = manifest.android?.queries;
  const usesAndroidExtras =
    (manifest.android?.metaData ?? []).length > 0 ||
    (queries?.packages ?? []).length > 0 ||
    (queries?.intents ?? []).length > 0;
  if (!hasAndroid && usesAndroidExtras) {
    issues.push(
      `plugin.json declares "android.metaData" or "android.queries" but this plugin ships no android/ directory.`,
    );
  }
  if (!hasIos && Object.keys(manifest.ios?.infoPlist ?? {}).length > 0) {
    issues.push(`plugin.json declares "ios.infoPlist" but this plugin ships no ios/ directory.`);
  }
  if (!hasIos && (manifest.ios?.backgroundTasks ?? []).length > 0) {
    issues.push(`plugin.json declares "ios.backgroundTasks" but this plugin ships no ios/ directory.`);
  }
  if (hasAndroid) issues.push(...androidResourceIssues(pluginDir));
  if (hasIos) issues.push(...privacyManifestIssues(pluginDir));
  return issues;
}

/**
 * Reports `backgroundMethods` that can't be called: names missing from `methods`, or an Android class that
 * doesn't extend `WefterPlugin`, which the shell can't create without a screen.
 */
function validateBackgroundMethods(manifest: PluginManifest, hasAndroid: boolean, androidSource: string): string[] {
  const background = manifest.backgroundMethods ?? [];
  if (background.length === 0) return [];
  const issues = background
    .filter((method) => !manifest.methods.includes(method))
    .map((method) => `plugin.json lists "${method}" in "backgroundMethods" but not in "methods".`);
  const className = classNameFor(manifest.name);
  if (hasAndroid && !extendsWefterPlugin(androidSource, className)) {
    issues.push(
      `plugin.json declares "backgroundMethods", so ${className} must extend WefterPlugin(context, dispatcher) in android/.`,
    );
  }
  return issues;
}

/** `dataSync` → `DATA_SYNC`, as in the `FOREGROUND_SERVICE_DATA_SYNC` permission. */
function toConstantCase(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

/**
 * Warns about Android components that need permissions the plugin doesn't declare: a foreground service
 * needs `FOREGROUND_SERVICE` and, since Android 14, `FOREGROUND_SERVICE_<TYPE>` for each type; a receiver for
 * `BOOT_COMPLETED` needs `RECEIVE_BOOT_COMPLETED`. Without them the service crashes when it starts, or the
 * receiver never runs.
 */
function componentPermissionWarnings(manifest: PluginManifest): string[] {
  const declared = new Set(manifest.permissions?.android ?? []);
  const missing = new Map<string, string>();
  for (const entry of manifest.android?.manifestEntries ?? []) {
    if (entry.type === "service" && entry.foregroundServiceType !== undefined) {
      missing.set("android.permission.FOREGROUND_SERVICE", entry.name);
      for (const type of entry.foregroundServiceType.split("|")) {
        if (type !== "shortService")
          missing.set(`android.permission.FOREGROUND_SERVICE_${toConstantCase(type)}`, entry.name);
      }
    }
    if (
      entry.type === "receiver" &&
      entry.intentFilters.some((f) => f.action === "android.intent.action.BOOT_COMPLETED")
    ) {
      missing.set("android.permission.RECEIVE_BOOT_COMPLETED", entry.name);
    }
  }
  return [...missing]
    .filter(([permission]) => !declared.has(permission))
    .map(([permission, component]) => `"${component}" needs ${permission}, which "permissions.android" doesn't list.`);
}

/** A `group:artifact:version` Gradle coordinate. */
const GRADLE_COORDINATE_PATTERN = /^[\w.-]+:[\w.-]+:[\w.+-]+$/;
/** A `group:artifact` Gradle coordinate whose version comes from a platform (BoM). */
const VERSIONLESS_COORDINATE_PATTERN = /^[\w.-]+:[\w.-]+$/;

/**
 * Reports Gradle dependencies of the wrong shape: libraries must be `group:artifact:version`, or
 * `group:artifact` when a platform gives the version; platforms must be `group:artifact:version`.
 */
function validateGradleCoordinates(manifest: PluginManifest): string[] {
  const issues: string[] = [];
  for (const dep of manifest.nativeDependencies?.android?.gradle ?? []) {
    if (typeof dep !== "string") {
      if (!GRADLE_COORDINATE_PATTERN.test(dep.platform)) {
        issues.push(
          `Malformed Gradle platform "${dep.platform}" in nativeDependencies.android.gradle — expected "group:artifact:version".`,
        );
      }
    } else if (!GRADLE_COORDINATE_PATTERN.test(dep) && !VERSIONLESS_COORDINATE_PATTERN.test(dep)) {
      issues.push(
        `Malformed Gradle coordinate "${dep}" in nativeDependencies.android.gradle — expected "group:artifact:version" ` +
          `(or "group:artifact" with a platform).`,
      );
    }
  }
  return issues;
}

/**
 * Warns about versionless libraries no platform of this plugin covers. Another installed plugin's platform
 * may still cover them, but sync fails if none does.
 */
function versionlessCoordinateWarnings(manifest: PluginManifest): string[] {
  const gradle = manifest.nativeDependencies?.android?.gradle ?? [];
  const platformGroups = gradle.flatMap((d) => (typeof d === "string" ? [] : [d.platform.split(":")[0]]));
  return gradle
    .filter((d): d is string => typeof d === "string" && VERSIONLESS_COORDINATE_PATTERN.test(d))
    .filter((d) => {
      const group = d.split(":")[0];
      return !platformGroups.some((g) => group === g || group.startsWith(`${g}.`));
    })
    .map(
      (d) =>
        `"${d}" has no version, and this plugin declares no Gradle platform (BoM) for its group. Sync fails unless ` +
        `another installed plugin declares one: add the version, or a { "platform": "…" } entry.`,
    );
}

/** Reports binaries declared for a platform the plugin doesn't ship. */
function validateBinaryPlatforms(manifest: PluginManifest, hasAndroid: boolean, hasIos: boolean): string[] {
  const issues: string[] = [];
  if (!hasAndroid && (manifest.nativeDependencies?.android?.aars ?? []).length > 0) {
    issues.push(`plugin.json declares "nativeDependencies.android.aars" but this plugin ships no android/ directory.`);
  }
  if (!hasIos && (manifest.nativeDependencies?.ios?.xcframeworks ?? []).length > 0) {
    issues.push(`plugin.json declares "nativeDependencies.ios.xcframeworks" but this plugin ships no ios/ directory.`);
  }
  return issues;
}

/** Reports platforms listed in `platforms` that have no source folder. */
function validatePlatformFolders(manifest: PluginManifest, pluginDir: string): string[] {
  return (manifest.platforms ?? [])
    .filter((p) => !existsSync(join(pluginDir, p)))
    .map((p) => `plugin.json lists "${p}" in "platforms" but this plugin ships no ${p}/ directory.`);
}

/**
 * Warnings about how a plugin is packaged that don't stop it from working: unknown `plugin.json` keys, no
 * `wefter` range, a source or resources folder for a platform it doesn't support, folders `package.json`
 * `files` leaves out, `@wefterjs/core` as a regular dependency, and type and resource names without the
 * plugin's prefix.
 */
function packagingWarnings(raw: unknown, manifest: PluginManifest, pluginDir: string): string[] {
  const warnings = findUnknownManifestKeys(raw).map(describeUnknownManifestKey);

  if (manifest.wefter === undefined) {
    warnings.push(
      `plugin.json has no "wefter" range, so apps can't tell which Wefter CLI versions it works with. Add one ` +
        `such as ">=1.0 <2".`,
    );
  }

  const plugin = { manifest, packageDir: pluginDir };
  for (const platform of ["android", "ios"] as const) {
    if (existsSync(join(pluginDir, platform)) && !supportedPlatforms(plugin).includes(platform)) {
      warnings.push(`${platform}/ is ignored: "platforms" in plugin.json doesn't list "${platform}".`);
    }
  }

  for (const platform of ["android", "ios"] as const) {
    if (hasPluginResources(pluginDir, platform) && !supportedPlatforms(plugin).includes(platform)) {
      warnings.push(`resources/${platform}/ is ignored: the plugin doesn't support ${platform}.`);
    }
  }

  let packageName: string | undefined;
  const packageJsonPath = join(pluginDir, "package.json");
  if (existsSync(packageJsonPath)) {
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      name?: string;
      keywords?: unknown;
      dependencies?: Record<string, string>;
      files?: string[];
    };
    packageName = pkg.name;
    if (!isOfficialPackage(pkg.name) && !(Array.isArray(pkg.keywords) && pkg.keywords.includes("wefter-plugin"))) {
      warnings.push(
        `package.json has no "wefter-plugin" keyword, so \`wefter search\` won't find it. Add it to "keywords".`,
      );
    }
    if (Array.isArray(pkg.files)) {
      const binaryFolders = (["android", "ios"] as const).flatMap((platform) =>
        pluginBinaries(plugin, platform).map((b) => b.path.replace(/^\.\//, "").split("/")[0]),
      );
      const folders = [...new Set(["android", "ios", "resources", ...binaryFolders])].filter((folder) =>
        existsSync(join(pluginDir, folder)),
      );
      const left = folders.filter(
        (folder) => !pkg.files!.some((entry) => entry.replace(/^\.\//, "").split("/")[0] === folder),
      );
      if (left.length > 0) {
        warnings.push(
          `package.json "files" leaves out ${left.map((f) => `${f}/`).join(", ")}, so npm won't publish ` +
            `${left.length === 1 ? "it" : "them"}. Add ${left.map((f) => `"${f}"`).join(", ")} to "files".`,
        );
      }
    }
    if (pkg.dependencies?.["@wefterjs/core"]) {
      warnings.push(
        `package.json lists @wefterjs/core under "dependencies". Move it to "peerDependencies" (and ` +
          `"devDependencies" for local builds), so the app and every plugin share one copy of core.`,
      );
    }
  }

  const nameWarning = bridgeNameWarning(manifest.name, packageName);
  if (nameWarning) warnings.push(nameWarning);

  for (const platform of supportedPlatforms(plugin)) {
    const unprefixed = unprefixedTypeNames(plugin, platform);
    if (unprefixed.length === 0) continue;
    const prefix = classNameFor(manifest.name).replace(/Plugin$/, "");
    warnings.push(
      `${platform}/ declares top-level ${unprefixed.length === 1 ? "type" : "types"} ` +
        `${unprefixed.map((t) => `"${t}"`).join(", ")} without the "${prefix}" prefix. Plugins share one ` +
        `namespace in the app, so a generic name can clash with another plugin's: rename ${unprefixed.length === 1 ? "it" : "them"} ` +
        `(e.g. "${prefix}${unprefixed[0]}") or make ${unprefixed.length === 1 ? "it" : "them"} private.`,
    );
  }

  const unprefixedResources = [
    ...(supportedPlatforms(plugin).includes("android") ? unprefixedAndroidResources(plugin) : []),
    ...(supportedPlatforms(plugin).includes("ios") ? unprefixedIosResources(plugin) : []),
  ];
  if (unprefixedResources.length > 0) {
    warnings.push(
      `${unprefixedResources.length === 1 ? "Resource" : "Resources"} ${unprefixedResources.map((r) => `"${r}"`).join(", ")} ` +
        `${unprefixedResources.length === 1 ? "doesn't" : "don't"} start with the plugin's name. Resources of all plugins share ` +
        `one namespace in the app, so prefix them (e.g. "${manifest.name.toLowerCase()}_…").`,
    );
  }

  return warnings;
}

/**
 * Checks that a folder is a valid Wefter plugin. In order, it checks that:
 *
 * - `plugin.json` exists and matches the schema;
 * - its `manifestVersion` is one this CLI understands, its `wefter` range is valid semver, and every listed
 *   platform has a source folder;
 * - there is native source for at least one platform;
 * - every annotated method and hook has the required signature;
 * - manifest entries and Gradle coordinates are valid;
 * - the declared methods and hooks match the source;
 * - dangerous Android permissions can be reported as denied.
 *
 * It stops at the first group of issues it finds.
 */
export function validatePluginDirectory(pluginDir: string): PluginValidationResult {
  const manifestPath = join(pluginDir, "plugin.json");
  if (!existsSync(manifestPath)) {
    return { valid: false, issues: ["No plugin.json found — not a Wefter plugin."] };
  }

  const raw = JSON.parse(readFileSync(manifestPath, "utf-8"));
  const parsed = PluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    return { valid: false, issues: [`Invalid plugin.json: ${parsed.error.message}`] };
  }
  const manifest = parsed.data;

  const compatibilityIssues = [
    ...manifestCompatibilityIssues(manifest, pluginDir),
    ...validatePlatformFolders(manifest, pluginDir),
  ];
  if (compatibilityIssues.length > 0) return { valid: false, issues: compatibilityIssues };

  const platforms: Platform[] = supportedPlatforms({ manifest, packageDir: pluginDir });
  const hasAndroid = platforms.includes("android");
  const hasIos = platforms.includes("ios");
  if (!hasAndroid && !hasIos) {
    return {
      valid: false,
      issues: [
        "No android/ or ios/ directory found — a Wefter plugin must ship native source for at least one platform.",
      ],
    };
  }

  const androidSource = hasAndroid ? readPluginKotlinSource(pluginDir) : "";
  const iosSource = hasIos ? readPluginSwiftSource(pluginDir) : "";

  const malformedIssues = [
    ...(hasAndroid
      ? findMalformedWefterMethods(androidSource).map(
          (line) => `Malformed @WefterMethod signature at line ${line} (android/)`,
        )
      : []),
    ...(hasAndroid
      ? findMalformedWefterHooks(androidSource).map(
          (line) => `Malformed @WefterHook signature at line ${line} (android/)`,
        )
      : []),
    ...(hasIos
      ? findMalformedWefterMethodsSwift(iosSource).map(
          (line) => `Malformed @WefterMethod signature at line ${line} (ios/)`,
        )
      : []),
    ...(hasIos
      ? findMalformedWefterHooksSwift(iosSource).map((line) => `Malformed @WefterHook signature at line ${line} (ios/)`)
      : []),
  ];
  if (malformedIssues.length > 0) return { valid: false, issues: malformedIssues };

  const schemaLevelIssues = [
    ...validateManifestEntries(manifest, hasAndroid, androidSource),
    ...validateEntitlementsPlatform(manifest, hasIos),
    ...validatePlatformExtras(manifest, pluginDir, hasAndroid, hasIos),
    ...validateGradleCoordinates(manifest),
    ...validateBinaryPlatforms(manifest, hasAndroid, hasIos),
    ...binaryIssues({ manifest, packageDir: pluginDir }),
    ...(hasAndroid ? androidAppHookIssues(androidSource) : []),
    ...validateBackgroundMethods(manifest, hasAndroid, androidSource),
  ];
  if (schemaLevelIssues.length > 0) return { valid: false, issues: schemaLevelIssues };

  const androidMethods = hasAndroid ? extractWefterMethods(androidSource) : [];
  const androidHooks = hasAndroid ? extractWefterHooks(androidSource) : [];
  const iosMethods = hasIos ? extractWefterMethodsSwift(iosSource) : [];
  const iosHooks = hasIos ? extractWefterHooksSwift(iosSource) : [];
  const androidAppHooks = hasAndroid ? extractAndroidAppHooks(androidSource) : [];
  const iosAppHooks = hasIos ? extractIosAppHooks(iosSource) : [];

  try {
    if (hasAndroid) auditPluginConsistency({ manifest, packageDir: pluginDir }, androidMethods, androidHooks);
    if (hasIos) auditPluginConsistency({ manifest, packageDir: pluginDir }, iosMethods, iosHooks);
  } catch (e) {
    return { valid: false, issues: [(e as Error).message] };
  }

  const permissionIssues = hasAndroid ? auditPermissionHandling(manifest, androidSource) : [];
  if (permissionIssues.length > 0) return { valid: false, issues: permissionIssues };

  return {
    valid: true,
    issues: [],
    warnings: [
      ...packagingWarnings(raw, manifest, pluginDir),
      ...componentPermissionWarnings(manifest),
      ...versionlessCoordinateWarnings(manifest),
      ...permissionApiWarnings(manifest),
      ...i18nWarnings(manifest.name, pluginDir),
      ...(hasIos ? iosBackgroundHookWarnings(manifest, iosAppHooks) : []),
      ...deprecatedApiWarnings({ android: androidSource, ios: iosSource }),
    ],
    manifest,
    extraction: hasAndroid
      ? {
          methods: androidMethods,
          hooks: androidHooks,
          appHooks: androidAppHooks,
          extendsWefterPlugin: extendsWefterPlugin(androidSource, classNameFor(manifest.name)),
        }
      : undefined,
    iosExtraction: hasIos ? { methods: iosMethods, hooks: iosHooks, appHooks: iosAppHooks } : undefined,
  };
}
