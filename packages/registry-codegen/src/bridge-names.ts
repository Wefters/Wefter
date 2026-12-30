/**
 * Bridge names (`name` in `plugin.json`) are how JavaScript reaches a plugin, so they must be unique in an
 * app. Unprefixed names are kept for the official `@wefterjs/*` plugins; third-party plugins prefix theirs
 * with their organisation or product (`acme-storage`, not `storage`), so two community plugins don't pick
 * the same word.
 */

/** The bridge names of the official `@wefterjs/*` plugins. */
export const OFFICIAL_BRIDGE_NAMES: ReadonlySet<string> = new Set([
  "app",
  "background",
  "biometric",
  "browser",
  "clipboard",
  "device",
  "dialog",
  "error-test",
  "flash-light",
  "haptics",
  "network",
  "notifications",
  "push-notification",
  "scanner",
  "screen",
  "secure-storage",
  "share",
  "storage",
]);

/** Whether `packageName` is an official Wefters package. */
export function isOfficialPackage(packageName: string | undefined): boolean {
  return packageName?.startsWith("@wefterjs/") ?? false;
}

/**
 * A warning when a third-party plugin's bridge name isn't prefixed: it is an official plugin's name, or a
 * single word. `null` for official packages and prefixed names.
 */
export function bridgeNameWarning(bridgeName: string, packageName: string | undefined): string | null {
  if (isOfficialPackage(packageName)) return null;
  if (OFFICIAL_BRIDGE_NAMES.has(bridgeName)) {
    return (
      `plugin.json "name" is "${bridgeName}", the bridge name of the official @wefterjs plugin, so an app can't ` +
      `use both. Prefix it with your organisation or product, such as "acme-${bridgeName}".`
    );
  }
  if (!bridgeName.includes("-")) {
    return (
      `plugin.json "name" "${bridgeName}" has no prefix. Unprefixed names are kept for @wefterjs plugins; ` +
      `prefix it with your organisation or product, such as "acme-${bridgeName}", so it doesn't clash with ` +
      `another plugin's.`
    );
  }
  return null;
}
