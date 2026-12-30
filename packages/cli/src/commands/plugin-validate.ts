import { binaryChecksum, validatePluginDirectory, type PluginValidationResult } from "@wefterjs/registry-codegen";

/** `wefter plugin validate`: checks that a folder is a valid Wefter plugin. */
export function pluginValidate(pluginDir: string): PluginValidationResult {
  return validatePluginDirectory(pluginDir);
}

/**
 * `wefter plugin checksum`: the SHA-256 Wefter checks for a prebuilt `.aar` file or `.xcframework` folder,
 * for `"sha256"` in `plugin.json`.
 */
export function pluginChecksum(path: string): string {
  return binaryChecksum(path);
}
