/**
 * Prebuilt libraries shipped inside a plugin package: `.aar` files on Android
 * (`nativeDependencies.android.aars`) and `.xcframework` folders on iOS (`nativeDependencies.ios.xcframeworks`),
 * for SDKs that are not on Maven or Swift Package Manager. Sync checks them, copies them into the native
 * projects and links them in.
 */

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import type { DiscoveredPlugin } from "./scan-plugins.js";
import { normalizeBinaryRef, type Platform } from "./schema/plugin-schema.js";

/** A prebuilt library a plugin declares. */
export interface PluginBinary {
  pluginName: string;
  platform: Platform;
  /** The path as written in `plugin.json`, relative to the package. */
  path: string;
  /** The absolute path in the installed package. */
  absolutePath: string;
  /** The checksum `plugin.json` gives, if any. */
  sha256?: string;
}

/** The file extension each platform's binaries must have. */
const BINARY_EXTENSION: Record<Platform, string> = { android: ".aar", ios: ".xcframework" };

/** The binaries a plugin declares for `platform`. */
export function pluginBinaries(plugin: DiscoveredPlugin, platform: Platform): PluginBinary[] {
  const refs =
    platform === "android"
      ? (plugin.manifest.nativeDependencies?.android?.aars ?? [])
      : (plugin.manifest.nativeDependencies?.ios?.xcframeworks ?? []);
  return refs.map((ref) => {
    const { path, sha256 } = normalizeBinaryRef(ref);
    return {
      pluginName: plugin.manifest.name,
      platform,
      path,
      absolutePath: resolve(plugin.packageDir, path),
      sha256: sha256?.toLowerCase(),
    };
  });
}

/** Files under `dir`, as `/`-separated paths relative to it, sorted. */
function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory() ? listFiles(join(dir, entry.name), rel) : [rel];
    })
    .sort();
}

/** The SHA-256 of a file's bytes, in hex. */
function hashFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * The SHA-256 Wefter uses for a binary. For a file (`.aar`) it is the file's own checksum, the same as
 * `shasum -a 256`. For a folder (`.xcframework`) it is the checksum of one line per file, sorted by path:
 * `<path>\0<file sha256>\n`. `wefter plugin checksum` prints it.
 */
export function binaryChecksum(path: string): string {
  if (!statSync(path).isDirectory()) return hashFile(path);
  const hash = createHash("sha256");
  for (const file of listFiles(path)) hash.update(`${file}\0${hashFile(join(path, file))}\n`);
  return hash.digest("hex");
}

/** A binary's size in bytes; a folder's is the sum of its files. */
export function binarySize(path: string): number {
  if (!statSync(path).isDirectory()) return statSync(path).size;
  return listFiles(path).reduce((total, file) => total + statSync(join(path, file)).size, 0);
}

/** Whether `child` is inside `parent`. */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel);
}

/**
 * Problems with a plugin's declared binaries: a path outside the package, a missing file, the wrong kind
 * (`.aar` must be a file, `.xcframework` a folder), or a checksum that doesn't match.
 */
export function binaryIssues(plugin: DiscoveredPlugin): string[] {
  const issues: string[] = [];
  for (const platform of ["android", "ios"] as const) {
    const field = platform === "android" ? "nativeDependencies.android.aars" : "nativeDependencies.ios.xcframeworks";
    for (const binary of pluginBinaries(plugin, platform)) {
      const label = `${field} entry "${binary.path}"`;
      if (!isInside(resolve(plugin.packageDir), binary.absolutePath)) {
        issues.push(`${label} must be a path inside the plugin package.`);
        continue;
      }
      if (extname(binary.path) !== BINARY_EXTENSION[platform]) {
        issues.push(`${label} must end in ${BINARY_EXTENSION[platform]}.`);
        continue;
      }
      if (!existsSync(binary.absolutePath)) {
        issues.push(`${label} doesn't exist in the plugin package.`);
        continue;
      }
      const isDirectory = statSync(binary.absolutePath).isDirectory();
      if (platform === "android" && isDirectory) issues.push(`${label} is a folder; an .aar is a file.`);
      if (platform === "ios" && !isDirectory) issues.push(`${label} is a file; an .xcframework is a folder.`);
      if (binary.sha256 && (platform === "ios") === isDirectory) {
        const actual = binaryChecksum(binary.absolutePath);
        if (actual !== binary.sha256) {
          issues.push(
            `${label} has SHA-256 ${actual}, but plugin.json expects ${binary.sha256}. The file changed since ` +
              `the checksum was written: check where it came from, then update the checksum.`,
          );
        }
      }
    }
  }
  return issues;
}

/** The name a `.xcframework` gives its Swift package binary target: the folder name without the extension. */
export function xcframeworkTargetName(path: string): string {
  return basename(path, ".xcframework");
}

/**
 * Binaries that would clash in the app: two `.xcframework`s with the same name (they become binary targets
 * of one Swift package, whose names must be unique), or two `.aar`s with the same file name.
 */
export function findBinaryClashes(androidPlugins: DiscoveredPlugin[], iosPlugins: DiscoveredPlugin[]): string[] {
  const clashes: string[] = [];
  const check = (plugins: DiscoveredPlugin[], platform: Platform, keyOf: (b: PluginBinary) => string, what: string) => {
    const owners = new Map<string, string>();
    for (const plugin of plugins) {
      for (const binary of pluginBinaries(plugin, platform)) {
        const key = keyOf(binary);
        const owner = owners.get(key);
        if (owner === undefined) owners.set(key, binary.pluginName);
        else if (owner !== binary.pluginName) {
          clashes.push(`Plugins "${owner}" and "${binary.pluginName}" both ship ${what} "${key}".`);
        }
      }
    }
  };
  check(androidPlugins, "android", (b) => basename(b.path), "the Android library");
  check(iosPlugins, "ios", (b) => xcframeworkTargetName(b.path), "the iOS framework");
  return clashes;
}

/** A folder name made safe for a path: the bridge name with anything but letters, digits, `_` and `-` removed. */
function folderNameFor(pluginName: string): string {
  return pluginName.replace(/[^A-Za-z0-9_-]/g, "_");
}

/**
 * Replaces `app/libs/plugins/` with each plugin's `.aar` files, in one folder per plugin.
 *
 * @returns The copied files, relative to the app module (`libs/plugins/<plugin>/<file>.aar`), for
 * `implementation(files(…))`.
 */
export function copyAndroidAars(plugins: DiscoveredPlugin[], appModuleDir: string): string[] {
  const destDir = join(appModuleDir, "libs", "plugins");
  rmSync(destDir, { recursive: true, force: true });
  const paths: string[] = [];
  for (const plugin of plugins) {
    for (const binary of pluginBinaries(plugin, "android")) {
      const target = join(destDir, folderNameFor(plugin.manifest.name), basename(binary.path));
      mkdirSync(join(target, ".."), { recursive: true });
      cpSync(binary.absolutePath, target);
      paths.push(relative(appModuleDir, target).split(sep).join("/"));
    }
  }
  return paths;
}

/** An `.xcframework` copied into the `NativeDependencies` package, as a binary target. */
export interface XcframeworkTarget {
  /** The binary target's name. */
  name: string;
  /** Its path relative to the package folder. */
  path: string;
}

/**
 * Replaces `NativeDependencies/Binaries/` with each plugin's `.xcframework` folders, one folder per plugin.
 *
 * @returns The binary targets for the generated `Package.swift`.
 */
export function copyIosXcframeworks(plugins: DiscoveredPlugin[], nativeDependenciesDir: string): XcframeworkTarget[] {
  const destDir = join(nativeDependenciesDir, "Binaries");
  rmSync(destDir, { recursive: true, force: true });
  const targets: XcframeworkTarget[] = [];
  for (const plugin of plugins) {
    for (const binary of pluginBinaries(plugin, "ios")) {
      const target = join(destDir, folderNameFor(plugin.manifest.name), basename(binary.path));
      mkdirSync(target, { recursive: true });
      cpSync(binary.absolutePath, target, { recursive: true });
      targets.push({
        name: xcframeworkTargetName(binary.path),
        path: relative(nativeDependenciesDir, target).split(sep).join("/"),
      });
    }
  }
  return targets;
}
