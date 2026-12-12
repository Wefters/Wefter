/**
 * Deprecated members of the plugin base classes (`WefterPlugin`, `BridgeDispatcher`) on each platform.
 *
 * The base classes are a public API for plugin authors and follow semver: a deprecated member stays for at
 * least one minor version, and removing one needs a CLI major version. `wefter plugin validate` warns when a
 * plugin's source uses one, so authors move off it before it goes. Add an entry here whenever a member is
 * marked deprecated in a shell template.
 */

import type { Platform } from "./schema/plugin-schema.js";

/** One deprecated member: where it lives, how to find its use in source, and what replaces it. */
export interface DeprecatedApi {
  platform: Platform;
  member: string;
  /** Matches a use of the member in plugin source. */
  pattern: RegExp;
  replacement: string;
}

export const DEPRECATED_APIS: readonly DeprecatedApi[] = [
  {
    platform: "android",
    member: "WefterPlugin.requestPermission(activity, permission, onResult)",
    pattern: /(?<![.\w]|\bfun\s+)requestPermission\s*\(/,
    replacement: "requestPermissions(listOf(permission)) { states -> … }",
  },
  {
    platform: "android",
    member: "BridgeDispatcher.requestPermission(activity, permission, onResult)",
    pattern: /\bdispatcher\s*\.\s*requestPermission\s*\(/,
    replacement: "WefterPlugin.requestPermissions(listOf(permission)) { states -> … }",
  },
];

/** Warnings for each deprecated member a plugin's source uses, by platform. */
export function deprecatedApiWarnings(sources: Partial<Record<Platform, string>>): string[] {
  return DEPRECATED_APIS.filter((api) => api.pattern.test(sources[api.platform] ?? "")).map(
    (api) =>
      `${api.platform}/ uses ${api.member}, which is deprecated and will be removed in a future major ` +
      `version of Wefter. Use ${api.replacement} instead.`,
  );
}
