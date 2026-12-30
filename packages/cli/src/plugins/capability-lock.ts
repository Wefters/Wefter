/**
 * `wefter.capabilities.lock.json` records what each plugin was allowed to do (its permissions,
 * entitlements, repositories, binaries, launch hooks, …) when the app's developer last accepted it. Commit
 * it: when a plugin update asks for more, sync stops until someone accepts the new capabilities, so they
 * don't slip in with an ordinary upgrade.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pluginCapabilities, type DiscoveredPlugin } from "@wefterjs/registry-codegen";

/** Name of the capability lockfile in the project root. */
export const CAPABILITY_LOCKFILE = "wefter.capabilities.lock.json";

/** Contents of the capability lockfile: each plugin's accepted capabilities. */
export interface CapabilityLock {
  plugins: Record<string, string[]>;
}

/** Capabilities that aren't in the lockfile yet, by plugin; empty plugins are left out. */
export type NewCapabilities = Record<string, string[]>;

/** Path of the capability lockfile. */
export function capabilityLockPath(projectDir: string): string {
  return join(projectDir, CAPABILITY_LOCKFILE);
}

/**
 * The parsed lockfile, or `null` when there is none.
 *
 * @throws {Error} When the file isn't a valid lockfile, naming it.
 */
export function readCapabilityLock(projectDir: string): CapabilityLock | null {
  const path = capabilityLockPath(projectDir);
  if (!existsSync(path)) return null;
  let parsed: unknown;
  let problem: string | null = null;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    problem = (error as Error).message;
  }
  if (problem !== null) throw new Error(`${CAPABILITY_LOCKFILE} is not valid JSON: ${problem}`);
  const plugins = (parsed as { plugins?: unknown } | null)?.plugins;
  if (typeof plugins !== "object" || plugins === null || Array.isArray(plugins)) {
    throw new Error(
      `${CAPABILITY_LOCKFILE} has no "plugins" object. Delete it to record the current capabilities again.`,
    );
  }
  return { plugins: plugins as Record<string, string[]> };
}

/** Each plugin's current capabilities, by name. */
export function currentCapabilities(plugins: DiscoveredPlugin[]): Record<string, string[]> {
  return Object.fromEntries(plugins.map((p) => [p.manifest.name, pluginCapabilities(p)]));
}

/**
 * The capabilities in `current` that `lock` doesn't list. A plugin missing from the lockfile counts as
 * entirely new. Capabilities a plugin no longer asks for are not reported: dropping them is always safe.
 */
export function findNewCapabilities(current: Record<string, string[]>, lock: CapabilityLock): NewCapabilities {
  const added: NewCapabilities = {};
  for (const [name, capabilities] of Object.entries(current)) {
    const accepted = new Set(lock.plugins[name] ?? []);
    const fresh = capabilities.filter((c) => !accepted.has(c));
    if (fresh.length > 0) added[name] = fresh;
  }
  return added;
}

/**
 * Writes `capabilities` as the accepted set. With `merge`, plugins already in the lockfile but not in
 * `capabilities` are kept (for `wefter add`, which accepts one plugin); otherwise they are dropped.
 */
export function writeCapabilityLock(
  projectDir: string,
  capabilities: Record<string, string[]>,
  { merge = false }: { merge?: boolean } = {},
): void {
  const existing = merge ? (readCapabilityLock(projectDir)?.plugins ?? {}) : {};
  const all = { ...existing, ...capabilities };
  const plugins = Object.fromEntries(
    Object.keys(all)
      .sort()
      .map((name) => [name, [...all[name]].sort()]),
  );
  writeFileSync(capabilityLockPath(projectDir), JSON.stringify({ plugins }, null, 2) + "\n", "utf-8");
}

/** The new capabilities as indented lines, for messages and prompts. */
export function formatNewCapabilities(added: NewCapabilities): string {
  return Object.entries(added)
    .map(([name, capabilities]) => [`  ${name}:`, ...capabilities.map((c) => `    + ${c}`)].join("\n"))
    .join("\n");
}
