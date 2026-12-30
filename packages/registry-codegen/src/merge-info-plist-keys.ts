/**
 * `Info.plist` keys that plugins declare in `ios.infoPlist` (such as `UIBackgroundModes` for silent push or
 * `LSApplicationQueriesSchemes` for `canOpenURL`), merged with the app's `ios.infoPlist` overrides and
 * written between the `WEFTER-INFOPLIST` markers.
 */

import { readFileSync, writeFileSync } from "node:fs";
import type { DiscoveredPlugin } from "./scan-plugins.js";
import type { PlistValue, PluginManifest } from "./schema/plugin-schema.js";
import { escapePlistText, parsePlist, renderPlistValue } from "./plist.js";

const START = "<!-- WEFTER-INFOPLIST-START -->";
const END = "<!-- WEFTER-INFOPLIST-END -->";

/** The merged `Info.plist` keys, sorted by key. */
export type IosInfoPlistKeys = Record<string, PlistValue>;

/** `"list"`, `"dictionary"` or the scalar's own type, for conflict messages. */
function kindOf(value: PlistValue): string {
  if (Array.isArray(value)) return "list";
  if (typeof value === "object") return "dictionary";
  return typeof value;
}

/**
 * Merges `incoming` into `current`: lists are combined without repeats, dictionaries are merged key by
 * key the same way, and equal scalars are kept.
 *
 * @returns The merged value, or `null` when the two can't be merged (different scalars or types).
 */
function mergeValues(current: PlistValue, incoming: PlistValue): PlistValue | null {
  // Recursive merge from hell. Lists get along, dictionaries fight it out key by key, and two different
  // strings means somebody gets a null to the face.
  if (Array.isArray(current) && Array.isArray(incoming)) {
    const seen = new Set(current.map((item) => JSON.stringify(item)));
    return [...current, ...incoming.filter((item) => !seen.has(JSON.stringify(item)))];
  }
  if (kindOf(current) === "dictionary" && kindOf(incoming) === "dictionary") {
    const merged: Record<string, PlistValue> = { ...(current as Record<string, PlistValue>) };
    for (const [key, value] of Object.entries(incoming as Record<string, PlistValue>)) {
      if (!(key in merged)) {
        merged[key] = value;
        continue;
      }
      const inner = mergeValues(merged[key], value);
      if (inner === null) return null;
      merged[key] = inner;
    }
    return merged;
  }
  return JSON.stringify(current) === JSON.stringify(incoming) ? current : null;
}

/**
 * The `Info.plist` keys a plugin sets: its `ios.infoPlist`, plus its `ios.backgroundTasks` in
 * `BGTaskSchedulerPermittedIdentifiers` (iOS ends an app that registers a task identifier missing there).
 */
export function pluginInfoPlistKeys(manifest: PluginManifest): Record<string, PlistValue> {
  const keys: Record<string, PlistValue> = { ...(manifest.ios?.infoPlist ?? {}) };
  const tasks = manifest.ios?.backgroundTasks ?? [];
  if (tasks.length > 0) {
    const declared = keys.BGTaskSchedulerPermittedIdentifiers;
    keys.BGTaskSchedulerPermittedIdentifiers = mergeValues(Array.isArray(declared) ? declared : [], tasks) ?? tasks;
  }
  return keys;
}

/**
 * Merges the `ios.infoPlist` keys of all plugins and applies the app's overrides.
 *
 * - Lists are combined without repeats, so two plugins can each add a background mode.
 * - A plugin's `ios.backgroundTasks` count as its `BGTaskSchedulerPermittedIdentifiers`.
 * - Dictionaries are merged key by key with the same rules.
 * - Two plugins setting different scalars, or values of different types, for the same key fail.
 * - The app's `overrides` replace a plugin's value; `null` removes the key.
 *
 * @throws {Error} Naming the key and the plugins when their values can't be merged.
 */
export function mergeIosInfoPlistKeys(
  plugins: DiscoveredPlugin[],
  overrides: Record<string, PlistValue | null> = {},
): IosInfoPlistKeys {
  const merged: IosInfoPlistKeys = {};
  const sources = new Map<string, string[]>();
  const conflicts: string[] = [];

  for (const plugin of plugins) {
    const name = plugin.manifest.name;
    for (const [key, value] of Object.entries(pluginInfoPlistKeys(plugin.manifest))) {
      const owners = sources.get(key) ?? [];
      if (!(key in merged)) {
        merged[key] = value;
      } else {
        const combined = mergeValues(merged[key], value);
        if (combined === null) {
          conflicts.push(
            `"${key}": plugin "${name}" sets ${JSON.stringify(value)}, but ${owners.map((o) => `"${o}"`).join(", ")} ` +
              `already set ${JSON.stringify(merged[key])}.`,
          );
          continue;
        }
        merged[key] = combined;
      }
      sources.set(key, [...owners, name]);
    }
  }

  if (conflicts.length > 0) {
    throw new Error(
      `iOS Info.plist keys conflict:\n${conflicts.map((c) => `  - ${c}`).join("\n")}\n` +
        `Lists and dictionaries are combined, but other values must match. Choose a value for the app in ` +
        `wefter.config.json's "ios": { "infoPlist": { … } }, or remove one of the plugins.`,
    );
  }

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

/** The top-level keys of `Info.plist` outside the `WEFTER-INFOPLIST` markers, or `[]` if it can't be read. */
function keysOutsideBlock(infoPlist: string): string[] {
  try {
    return Object.keys(parsePlist(infoPlist.replace(new RegExp(`${START}[\\s\\S]*?${END}`), "")));
  } catch {
    return [];
  }
}

/**
 * Writes `keys` into `Info.plist` between the `WEFTER-INFOPLIST` markers, replacing what an earlier sync
 * wrote. Projects made before the markers existed get them before the `WEFTER-PERMISSIONS` block, or at
 * the start of the root dictionary.
 *
 * @throws {Error} When `Info.plist` already has one of the keys outside the markers (written by hand in
 * an ejected project), since the key would then appear twice.
 */
export function writeIosInfoPlistKeys(infoPlistPath: string, keys: IosInfoPlistKeys): void {
  const current = readFileSync(infoPlistPath, "utf-8");
  const duplicates = keysOutsideBlock(current).filter((key) => key in keys);
  if (duplicates.length > 0) {
    throw new Error(
      `Info.plist already sets ${duplicates.map((k) => `"${k}"`).join(", ")}, which plugins or ` +
        `wefter.config.json's "ios.infoPlist" also set. Remove ${duplicates.length === 1 ? "it" : "them"} from ` +
        `Info.plist (outside the WEFTER-INFOPLIST markers) and set the value in "ios.infoPlist" instead.`,
    );
  }

  const lines = Object.entries(keys).flatMap(([key, value]) => [
    `\t<key>${escapePlistText(key)}</key>`,
    ...renderPlistValue(value, 1),
  ]);
  const block = [START, ...lines, `\t${END}`].join("\n");

  let updated: string;
  if (current.includes(START)) {
    updated = current.replace(new RegExp(`${START}[\\s\\S]*?${END}`), () => block);
  } else if (current.includes("<!-- WEFTER-PERMISSIONS-START -->")) {
    updated = current.replace(
      "<!-- WEFTER-PERMISSIONS-START -->",
      () => `${block}\n\t<!-- WEFTER-PERMISSIONS-START -->`,
    );
  } else {
    updated = current.replace(/(<dict>)/, (match) => `${match}\n\t${block}`);
  }
  writeFileSync(infoPlistPath, updated);
}
