/**
 * Merges the iOS entitlements an environment needs: the app's own (Universal Links domains), every
 * plugin's `ios.entitlements`, and the app's `ios.entitlements` overrides from `wefter.config.json`.
 */

import type { DiscoveredPlugin } from "./scan-plugins.js";
import type { EntitlementValue } from "./schema/plugin-schema.js";

/** An environment's entitlements, by key. */
export type IosEntitlements = Record<string, EntitlementValue>;

/**
 * Entitlements Apple grants only after a request, so an app using them can't be signed until Apple
 * approves it. A key ending in `*` matches every key starting with the rest.
 */
export const APPROVAL_REQUIRED_ENTITLEMENTS = [
  "com.apple.developer.healthkit",
  "com.apple.developer.family-controls",
  "com.apple.developer.carplay-*",
] as const;

/** Whether Apple has to approve `key` before an app can be signed with it. */
export function needsAppleApproval(key: string): boolean {
  return APPROVAL_REQUIRED_ENTITLEMENTS.some((pattern) =>
    pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern,
  );
}

/** A value and the plugins that asked for it, for conflict messages. */
interface Claim {
  value: EntitlementValue;
  from: string[];
}

function describe(value: EntitlementValue): string {
  return Array.isArray(value) ? `[${value.map((v) => JSON.stringify(v)).join(", ")}]` : JSON.stringify(value);
}

/**
 * Builds one environment's entitlements:
 *
 * 1. `base`: what the app's own settings need, such as `com.apple.developer.associated-domains` for
 *    Universal Links.
 * 2. Plus each plugin's `ios.entitlements`. Lists are joined without duplicates; two plugins (or a plugin
 *    and `base`) giving different strings or booleans for one key is an error.
 * 3. Then `overrides`, the app's `ios.entitlements`, which win: a value replaces the merged one, and `null`
 *    removes the key.
 *
 * Keys come out sorted, so the generated file doesn't change between syncs.
 *
 * @throws {Error} Naming both sources and the key, when values conflict.
 */
export function mergeIosEntitlements(
  plugins: DiscoveredPlugin[],
  base: IosEntitlements = {},
  overrides: Record<string, EntitlementValue | null> = {},
): IosEntitlements {
  const claims = new Map<string, Claim>();
  const conflicts: string[] = [];

  const add = (key: string, value: EntitlementValue, source: string) => {
    const claim = claims.get(key);
    if (claim === undefined) {
      claims.set(key, { value: Array.isArray(value) ? [...value] : value, from: [source] });
      return;
    }
    if (Array.isArray(claim.value) && Array.isArray(value)) {
      for (const item of value) if (!claim.value.includes(item)) claim.value.push(item);
      claim.from.push(source);
    } else if (claim.value === value) {
      claim.from.push(source);
    } else {
      conflicts.push(
        `"${key}": ${claim.from.map((f) => `${f} sets ${describe(claim.value)}`).join(", ")}, but ${source} sets ` +
          `${describe(value)}.`,
      );
    }
  };

  for (const [key, value] of Object.entries(base)) add(key, value, "the app's own settings");
  for (const plugin of plugins) {
    for (const [key, value] of Object.entries(plugin.manifest.ios?.entitlements ?? {})) {
      add(key, value, `plugin "${plugin.manifest.name}"`);
    }
  }

  if (conflicts.length > 0) {
    throw new Error(
      `iOS entitlements conflict:\n${conflicts.map((c) => `  - ${c}`).join("\n")}\n` +
        `Choose the value in wefter.config.json ("ios": { "entitlements": { … } }), or remove one of the plugins.`,
    );
  }

  const merged: IosEntitlements = Object.fromEntries([...claims].map(([key, claim]) => [key, claim.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return Object.fromEntries(
    Object.keys(merged)
      .sort()
      .map((key) => [key, merged[key]]),
  );
}
