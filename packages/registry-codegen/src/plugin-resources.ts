/**
 * Plugin resources: files in a plugin's `resources/android/` (res-style folders such as `drawable/`,
 * `raw/`, `xml/`, `values/`) and `resources/ios/` (asset catalogs, sounds, nibs and storyboards, and a
 * `PrivacyInfo.xcprivacy`). Sync copies them into the native projects, checks that no two plugins (or a
 * plugin and the shell) provide the same resource, and merges privacy manifests into the app's.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { DiscoveredPlugin } from "./scan-plugins.js";
import type { Platform, PlistValue } from "./schema/plugin-schema.js";
import { parsePlist, renderPlistDocument } from "./plist.js";

/** The folder of a plugin's resources for `platform`. */
export function pluginResourcesDir(packageDir: string, platform: Platform): string {
  return join(packageDir, "resources", platform);
}

/** Whether the plugin ships resources for `platform`. */
export function hasPluginResources(packageDir: string, platform: Platform): boolean {
  const dir = pluginResourcesDir(packageDir, platform);
  return existsSync(dir) && readdirSync(dir).length > 0;
}

/** A folder name made safe for a path: the bridge name with anything but letters, digits, `_` and `-` removed. */
function folderNameFor(pluginName: string): string {
  return pluginName.replace(/[^A-Za-z0-9_-]/g, "_");
}

/** Files under `dir`, as paths relative to it, recursively. */
function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(join(dir, entry.name), rel) : [rel];
  });
}

/** Whether `name` (lowercased, separators removed) starts with the plugin's name the same way. */
function hasPluginPrefix(name: string, pluginName: string): boolean {
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalize(name).startsWith(normalize(pluginName));
}

// ── Android ────────────────────────────────────────────────────────────────────────────────────────────

/** The resource folder types Android accepts (before any `-qualifier`, as in `drawable-hdpi`). */
export const ANDROID_RESOURCE_TYPES = [
  "anim",
  "animator",
  "color",
  "drawable",
  "font",
  "interpolator",
  "layout",
  "menu",
  "mipmap",
  "navigation",
  "raw",
  "transition",
  "values",
  "xml",
] as const;

/** The resource type each `values/` element declares; `item` uses its `type` attribute. */
const VALUES_TAG_TYPES: Record<string, string> = {
  string: "string",
  plurals: "plurals",
  "string-array": "array",
  "integer-array": "array",
  array: "array",
  color: "color",
  dimen: "dimen",
  bool: "bool",
  integer: "integer",
  fraction: "fraction",
  style: "style",
  attr: "attr",
  "declare-styleable": "styleable",
};

/** An Android resource, such as `drawable/push_ic_stat`, and the file it comes from. */
export interface AndroidResource {
  key: string;
  file: string;
}

/** The resources a `values/*.xml` file declares, as `type/name`. */
function valuesResources(xml: string): string[] {
  // Android's values XML, where <string>, <color> and the mystery <item type="whatever"> all live
  // together like shitty flatmates. Regex again. We know. Shut up.
  const body = xml.replace(/<!--[\s\S]*?-->/g, "");
  const keys: string[] = [];
  for (const match of body.matchAll(/<([a-z-]+)\b([^>]*)>/g)) {
    const [, tag, attributes] = match;
    const name = /\bname="([^"]+)"/.exec(attributes)?.[1];
    if (!name) continue;
    const type = tag === "item" ? /\btype="([^"]+)"/.exec(attributes)?.[1] : VALUES_TAG_TYPES[tag];
    if (type) keys.push(`${type}/${name}`);
  }
  return keys;
}

/**
 * The resources in an Android `res`-style folder, as `type/name` with the file each comes from. A file
 * in `drawable-hdpi/` and one in `drawable-xhdpi/` with the same name are the same resource.
 */
export function collectAndroidResources(resDir: string): AndroidResource[] {
  if (!existsSync(resDir)) return [];
  const resources: AndroidResource[] = [];
  for (const folder of readdirSync(resDir, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const type = folder.name.split("-")[0];
    for (const file of readdirSync(join(resDir, folder.name))) {
      const path = `${folder.name}/${file}`;
      if (type === "values") {
        if (!file.endsWith(".xml")) continue;
        for (const key of valuesResources(readFileSync(join(resDir, path), "utf-8")))
          resources.push({ key, file: path });
      } else {
        resources.push({ key: `${type}/${file.split(".")[0]}`, file: path });
      }
    }
  }
  return resources;
}

/**
 * Problems with a plugin's `resources/android/` that would fail the Android build: folders that are not a
 * resource type, files outside a type folder, and file names other than lowercase letters, digits and `_`.
 */
export function androidResourceIssues(packageDir: string): string[] {
  const dir = pluginResourcesDir(packageDir, "android");
  if (!existsSync(dir)) return [];
  const issues: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      issues.push(`resources/android/${entry.name} must be inside a resource folder such as drawable/ or raw/.`);
      continue;
    }
    const type = entry.name.split("-")[0];
    if (!(ANDROID_RESOURCE_TYPES as readonly string[]).includes(type)) {
      issues.push(
        `resources/android/${entry.name}/ is not an Android resource folder. Use one of: ` +
          `${ANDROID_RESOURCE_TYPES.join(", ")} (with optional qualifiers, such as drawable-hdpi).`,
      );
      continue;
    }
    for (const file of readdirSync(join(dir, entry.name))) {
      if (!/^[a-z][a-z0-9_]*(\.[A-Za-z0-9]+)*$/.test(file)) {
        issues.push(
          `resources/android/${entry.name}/${file}: Android resource file names may only use lowercase letters, ` +
            `digits and "_", and must start with a letter.`,
        );
      }
    }
  }
  return issues;
}

/** Android resources of a plugin whose name doesn't start with the plugin's name. */
export function unprefixedAndroidResources(plugin: DiscoveredPlugin): string[] {
  const keys = collectAndroidResources(pluginResourcesDir(plugin.packageDir, "android")).map((r) => r.key);
  return [...new Set(keys)].filter((key) => !hasPluginPrefix(key.split("/")[1], plugin.manifest.name));
}

/**
 * Android resources provided by more than one plugin, or by a plugin and the shell (`shellResDir`, the
 * app's own `res/`). Gradle fails with "Duplicate resources" on either.
 */
export function findAndroidResourceClashes(plugins: DiscoveredPlugin[], shellResDir?: string): string[] {
  const owners = new Map<string, string>();
  for (const resource of shellResDir ? collectAndroidResources(shellResDir) : []) owners.set(resource.key, "");
  const clashes = new Map<string, Set<string>>();
  for (const plugin of plugins) {
    const name = plugin.manifest.name;
    for (const { key } of collectAndroidResources(pluginResourcesDir(plugin.packageDir, "android"))) {
      const owner = owners.get(key);
      if (owner === undefined) owners.set(key, name);
      else if (owner !== name) clashes.set(key, new Set([...(clashes.get(key) ?? [owner]), name]));
    }
  }
  return [...clashes].map(([key, names]) => {
    const list = [...names];
    const who =
      list[0] === ""
        ? `the Wefter shell and ${list
            .slice(1)
            .map((n) => `"${n}"`)
            .join(", ")}`
        : list.map((n) => `"${n}"`).join(" and ");
    return `Android resource "${key}" is provided by ${who}. Prefix resource names with the plugin's name (e.g. "${list[list.length - 1].toLowerCase()}_${key.split("/")[1]}").`;
  });
}

/**
 * Replaces `destDir` (the app's `src/main/res-plugins/`) with one folder per plugin holding its
 * `resources/android/`.
 *
 * @returns The folders created, relative to the app module's `src/main/` parent (`src/main/res-plugins/<plugin>`).
 */
export function copyAndroidPluginResources(
  plugins: DiscoveredPlugin[],
  destDir: string,
  appModuleDir: string,
): string[] {
  rmSync(destDir, { recursive: true, force: true });
  const dirs: string[] = [];
  for (const plugin of plugins) {
    if (!hasPluginResources(plugin.packageDir, "android")) continue;
    const target = join(destDir, folderNameFor(plugin.manifest.name));
    mkdirSync(target, { recursive: true });
    cpSync(pluginResourcesDir(plugin.packageDir, "android"), target, { recursive: true });
    dirs.push(relative(appModuleDir, target).split("\\").join("/"));
  }
  return dirs;
}

const RES_START = "// WEFTER-PLUGIN-RES-START";
const RES_END = "// WEFTER-PLUGIN-RES-END";

/**
 * Adds each plugin resource folder to the `main` source set's `res` folders in the app's
 * `build.gradle.kts`, between the `WEFTER-PLUGIN-RES` markers (created inside `android {` the first time).
 */
export function injectAndroidResourceDirs(buildGradlePath: string, dirs: string[]): void {
  const lines =
    dirs.length > 0 ? [`    sourceSets.getByName("main").res.srcDirs(${dirs.map((d) => `"${d}"`).join(", ")})`] : [];
  const block = [RES_START, ...lines, `    ${RES_END}`].join("\n");
  const current = readFileSync(buildGradlePath, "utf-8");
  const updated = current.includes(RES_START)
    ? current.replace(new RegExp(`${RES_START}[\\s\\S]*?${RES_END}`), () => block)
    : current.replace(/^android \{\n/m, (open) => `${open}    ${block}\n\n`);
  writeFileSync(buildGradlePath, updated);
}

// ── iOS ────────────────────────────────────────────────────────────────────────────────────────────────

/** The privacy manifest file name, in a plugin's `resources/ios/` and in the app. */
export const PRIVACY_MANIFEST_FILE = "PrivacyInfo.xcprivacy";

/** Asset catalog folders whose name is an asset name. */
const ASSET_EXTENSIONS = new Set([
  ".imageset",
  ".colorset",
  ".dataset",
  ".appiconset",
  ".symbolset",
  ".iconset",
  ".imagestack",
  ".brandassets",
]);

/** The file name a resource gets in the app bundle: `.xib` and `.storyboard` are compiled. */
function bundleName(name: string): string {
  if (name.endsWith(".xib")) return name.replace(/\.xib$/, ".nib");
  if (name.endsWith(".storyboard")) return name.replace(/\.storyboard$/, ".storyboardc");
  return name;
}

/** The asset names in an asset catalog, recursively through its groups. */
function assetNames(catalogDir: string): string[] {
  return readdirSync(catalogDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      ASSET_EXTENSIONS.has(extname(entry.name))
        ? [basename(entry.name, extname(entry.name))]
        : assetNames(join(catalogDir, entry.name)),
    );
}

/**
 * What a folder of iOS resources puts in the app bundle, as keys: `asset:<name>` for each asset in an
 * asset catalog, `file:<name>` for each other file (folders flatten, so only the name counts), and
 * `file:<lang>.lproj/<name>` for localized files. The root `PrivacyInfo.xcprivacy` is left out: it is
 * merged into the app's, not copied.
 */
export function collectIosResources(dir: string, root = true): string[] {
  if (!existsSync(dir)) return [];
  const keys: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (root && entry.name === PRIVACY_MANIFEST_FILE) continue;
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory() && entry.name.endsWith(".xcassets")) {
      keys.push(...assetNames(path).map((name) => `asset:${name}`));
    } else if (entry.isDirectory() && entry.name.endsWith(".lproj")) {
      keys.push(...listFiles(path).map((file) => `file:${entry.name}/${bundleName(basename(file))}`));
    } else if (entry.isDirectory() && extname(entry.name) === "") {
      keys.push(...collectIosResources(path, false));
    } else {
      keys.push(`file:${bundleName(entry.name)}`);
    }
  }
  return keys;
}

/** Bundle names the shell itself uses, which plugin resources must not take. */
const SHELL_BUNDLE_FILES = ["Info.plist", PRIVACY_MANIFEST_FILE, "LaunchScreen.storyboardc", "www", "Assets.car"];

/** The shell's own bundle keys: its fixed files, its `Resources/` folder and the assets in `Assets.xcassets`. */
function shellIosResources(appDir: string): string[] {
  const resourcesDir = join(appDir, "Resources");
  const resources = existsSync(resourcesDir)
    ? readdirSync(resourcesDir)
        .filter((name) => name !== "Plugins")
        .map((name) => `file:${name}`)
    : [];
  const catalog = join(appDir, "Assets.xcassets");
  return [
    ...SHELL_BUNDLE_FILES.map((name) => `file:${name}`),
    ...resources,
    ...(existsSync(catalog) ? assetNames(catalog).map((name) => `asset:${name}`) : []),
  ];
}

/** iOS resources of a plugin whose name doesn't start with the plugin's name. */
export function unprefixedIosResources(plugin: DiscoveredPlugin): string[] {
  return collectIosResources(pluginResourcesDir(plugin.packageDir, "ios"))
    .map((key) => key.replace(/^(asset|file):/, "").replace(/^[^/]+\.lproj\//, ""))
    .filter((name) => !hasPluginPrefix(name, plugin.manifest.name))
    .filter((name, index, all) => all.indexOf(name) === index);
}

/**
 * iOS resources provided by more than one plugin, or by a plugin and the shell (`appDir`). Xcode fails with
 * "Multiple commands produce" for files, and picks one at random for assets.
 */
export function findIosResourceClashes(plugins: DiscoveredPlugin[], appDir?: string): string[] {
  const owners = new Map<string, string>();
  for (const key of appDir ? shellIosResources(appDir) : []) owners.set(key, "");
  const clashes = new Map<string, Set<string>>();
  for (const plugin of plugins) {
    const name = plugin.manifest.name;
    for (const key of collectIosResources(pluginResourcesDir(plugin.packageDir, "ios"))) {
      const owner = owners.get(key);
      if (owner === undefined) owners.set(key, name);
      else if (owner !== name) clashes.set(key, new Set([...(clashes.get(key) ?? [owner]), name]));
    }
  }
  return [...clashes].map(([key, names]) => {
    const list = [...names];
    const who =
      list[0] === ""
        ? `the Wefter shell and ${list
            .slice(1)
            .map((n) => `"${n}"`)
            .join(", ")}`
        : list.map((n) => `"${n}"`).join(" and ");
    const [kind, name] = key.split(/:(.*)/s);
    return `iOS ${kind === "asset" ? "asset" : "resource file"} "${name}" is provided by ${who}. Prefix resource names with the plugin's name.`;
  });
}

/**
 * Replaces `destDir` (the app's `Resources/Plugins/`) with one folder per plugin holding its
 * `resources/ios/`, without the privacy manifest. The folder is part of the app target's synchronized
 * `Resources` group, so Xcode builds and bundles everything in it.
 *
 * @returns Names of the plugins that had iOS resources.
 */
export function copyIosPluginResources(plugins: DiscoveredPlugin[], destDir: string): string[] {
  rmSync(destDir, { recursive: true, force: true });
  const copied: string[] = [];
  for (const plugin of plugins) {
    if (!hasPluginResources(plugin.packageDir, "ios")) continue;
    const source = pluginResourcesDir(plugin.packageDir, "ios");
    const files = readdirSync(source).filter((name) => name !== PRIVACY_MANIFEST_FILE && !name.startsWith("."));
    if (files.length === 0) continue;
    const target = join(destDir, folderNameFor(plugin.manifest.name));
    mkdirSync(target, { recursive: true });
    for (const name of files) cpSync(join(source, name), join(target, name), { recursive: true });
    copied.push(plugin.manifest.name);
  }
  return copied;
}

/** A privacy manifest to merge, and who it comes from (a plugin's name, or "the app"). */
export interface PrivacyManifestSource {
  source: string;
  manifest: Record<string, PlistValue>;
}

/**
 * Reads a plugin's `resources/ios/PrivacyInfo.xcprivacy`.
 *
 * @returns The parsed manifest, or `null` when the plugin has none.
 * @throws {Error} When the file is not a valid plist.
 */
export function readPluginPrivacyManifest(packageDir: string): Record<string, PlistValue> | null {
  const path = join(pluginResourcesDir(packageDir, "ios"), PRIVACY_MANIFEST_FILE);
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  return parsePlist(readFileSync(path, "utf-8"));
}

/** Problems with a plugin's privacy manifest: a file that isn't a plist, or one in `ios/`, where it would clash. */
export function privacyManifestIssues(packageDir: string): string[] {
  const issues: string[] = [];
  try {
    readPluginPrivacyManifest(packageDir);
  } catch (error) {
    issues.push(`resources/ios/${PRIVACY_MANIFEST_FILE}: ${(error as Error).message}`);
  }
  const iosDir = join(packageDir, "ios");
  if (existsSync(iosDir) && listFiles(iosDir).some((file) => basename(file) === PRIVACY_MANIFEST_FILE)) {
    issues.push(
      `ios/ contains a ${PRIVACY_MANIFEST_FILE}, which would clash with the app's. Move it to ` +
        `resources/ios/${PRIVACY_MANIFEST_FILE}: Wefter merges it into the app's privacy manifest.`,
    );
  }
  return issues;
}

/** The value at `key` of a dictionary, or `undefined`. */
function field(dict: PlistValue, key: string): PlistValue | undefined {
  return typeof dict === "object" && !Array.isArray(dict) ? dict[key] : undefined;
}

/** The strings in a list value, ignoring anything else. */
function strings(value: PlistValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** The dictionaries in a list value, ignoring anything else. */
function dicts(value: PlistValue | undefined): Array<Record<string, PlistValue>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, PlistValue> => typeof item === "object" && !Array.isArray(item))
    : [];
}

/** `items` without repeats, keeping the first of each. */
function unique(items: string[]): string[] {
  return [...new Set(items)];
}

/**
 * Merges privacy manifests into `base` (the app's own):
 *
 * - `NSPrivacyTracking` is true if any manifest says so;
 * - `NSPrivacyTrackingDomains` are combined;
 * - `NSPrivacyCollectedDataTypes` are combined by data type: linked or used for tracking if any manifest
 *   says so, with all purposes;
 * - `NSPrivacyAccessedAPITypes` are combined by API type, with all reasons.
 *
 * Other keys of `base` are kept.
 */
export function mergePrivacyManifests(
  base: Record<string, PlistValue>,
  sources: PrivacyManifestSource[],
): Record<string, PlistValue> {
  const all = [base, ...sources.map((s) => s.manifest)];

  const collected = new Map<string, { linked: boolean; tracking: boolean; purposes: string[] }>();
  const accessed = new Map<string, string[]>();
  for (const manifest of all) {
    for (const entry of dicts(manifest.NSPrivacyCollectedDataTypes)) {
      const type = field(entry, "NSPrivacyCollectedDataType");
      if (typeof type !== "string") continue;
      const current = collected.get(type) ?? { linked: false, tracking: false, purposes: [] };
      collected.set(type, {
        linked: current.linked || field(entry, "NSPrivacyCollectedDataTypeLinked") === true,
        tracking: current.tracking || field(entry, "NSPrivacyCollectedDataTypeTracking") === true,
        purposes: unique([...current.purposes, ...strings(field(entry, "NSPrivacyCollectedDataTypePurposes"))]),
      });
    }
    for (const entry of dicts(manifest.NSPrivacyAccessedAPITypes)) {
      const type = field(entry, "NSPrivacyAccessedAPIType");
      if (typeof type !== "string") continue;
      accessed.set(
        type,
        unique([...(accessed.get(type) ?? []), ...strings(field(entry, "NSPrivacyAccessedAPITypeReasons"))]),
      );
    }
  }

  return {
    ...base,
    NSPrivacyTracking: all.some((m) => m.NSPrivacyTracking === true),
    NSPrivacyTrackingDomains: unique(all.flatMap((m) => strings(m.NSPrivacyTrackingDomains))),
    NSPrivacyCollectedDataTypes: [...collected].map(([type, value]) => ({
      NSPrivacyCollectedDataType: type,
      NSPrivacyCollectedDataTypeLinked: value.linked,
      NSPrivacyCollectedDataTypeTracking: value.tracking,
      NSPrivacyCollectedDataTypePurposes: value.purposes,
    })),
    NSPrivacyAccessedAPITypes: [...accessed].map(([type, reasons]) => ({
      NSPrivacyAccessedAPIType: type,
      NSPrivacyAccessedAPITypeReasons: reasons,
    })),
  };
}

/** First comment of a privacy manifest written by sync. */
export const PRIVACY_MANIFEST_HEADER =
  "<!-- Merged by `wefter sync` from the shell's privacy manifest, ios.privacyManifest and plugins' resources/ios/PrivacyInfo.xcprivacy. -->";

/**
 * Merges plugins' privacy manifests (and any `extra`, such as the app's own) into the app's
 * `PrivacyInfo.xcprivacy` at `appManifestPath`.
 *
 * @returns The sources that contributed, plugin names first.
 */
export function writeMergedPrivacyManifest(
  plugins: DiscoveredPlugin[],
  appManifestPath: string,
  extra: PrivacyManifestSource[] = [],
): string[] {
  const sources: PrivacyManifestSource[] = [];
  for (const plugin of plugins) {
    const manifest = readPluginPrivacyManifest(plugin.packageDir);
    if (manifest) sources.push({ source: plugin.manifest.name, manifest });
  }
  sources.push(...extra);
  if (sources.length === 0) return [];
  const base = existsSync(appManifestPath) ? parsePlist(readFileSync(appManifestPath, "utf-8")) : {};
  writeFileSync(appManifestPath, renderPlistDocument(mergePrivacyManifests(base, sources), PRIVACY_MANIFEST_HEADER));
  return sources.map((s) => s.source);
}
