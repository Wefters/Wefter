import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { PluginManifestSchema, type PluginManifest } from "./schema/plugin-schema.js";
import { findUnknownManifestKeys, type UnknownManifestKey } from "./unknown-manifest-keys.js";

/**
 * An installed plugin: its parsed `plugin.json` and the folder it lives in. `unknownKeys` lists the keys of
 * its `plugin.json` that this version of Wefter doesn't know and ignores.
 */
export interface DiscoveredPlugin {
  manifest: PluginManifest;
  packageDir: string;
  unknownKeys?: UnknownManifestKey[];
}

/**
 * Loads the `plugin.json` of each named package. Packages without one are skipped.
 *
 * @param nodeModulesDir Folder that holds the packages.
 * @param packageNames Package names to look at, relative to `nodeModulesDir`.
 * @throws {Error} When a `plugin.json` does not match the schema.
 */
export function scanPlugins(nodeModulesDir: string, packageNames: string[]): DiscoveredPlugin[] {
  const discovered: DiscoveredPlugin[] = [];

  for (const pkgName of packageNames) {
    const packageDir = join(nodeModulesDir, pkgName);
    const manifestPath = join(packageDir, "plugin.json");
    if (!existsSync(manifestPath)) continue;

    const raw = JSON.parse(readFileSync(manifestPath, "utf-8"));
    const result = PluginManifestSchema.safeParse(raw);
    if (!result.success) {
      throw new Error(`Invalid plugin.json in ${pkgName}: ${result.error.message}`);
    }
    const unknownKeys = findUnknownManifestKeys(raw);
    discovered.push({ manifest: result.data, packageDir, ...(unknownKeys.length > 0 ? { unknownKeys } : {}) });
  }

  return discovered;
}
