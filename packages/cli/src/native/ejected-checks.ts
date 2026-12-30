/**
 * Compatibility warnings for ejected native projects whose template predates app lifecycle hooks or
 * `BackgroundBridge`.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { DiscoveredPlugin } from "@wefterjs/registry-codegen";

export interface AppHooksSummary {
  any: { android: string[]; ios: string[] };
  backgroundTasks: Array<{ plugin: string }>;
}

/**
 * Warnings for an ejected project made from a template older than app lifecycle hooks: sync doesn't
 * update its `AndroidManifest.xml`, `WefterApplication.kt` or `PluginHost.swift`, so the hooks of its
 * plugins would never run (or, on iOS, not compile).
 */
export function ejectedAppHookWarnings(manifestPath: string, iosAppDirPath: string, hooks: AppHooksSummary): string[] {
  const warnings: string[] = [];
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf-8") : "");
  if (hooks.any.android.length > 0 && !/android:name="[\w.]*WefterApplication"/.test(read(manifestPath))) {
    warnings.push(
      `${hooks.any.android.map((n) => `"${n}"`).join(", ")} declare Android app lifecycle hooks, but this ` +
        `ejected project has no WefterApplication, so they never run. Copy WefterApplication.kt from the ` +
        `Android template and set android:name=".WefterApplication" on <application>.`,
    );
  }
  const iosUsesHooks = hooks.any.ios.length > 0 || hooks.backgroundTasks.length > 0;
  if (iosUsesHooks && !read(join(iosAppDirPath, "PluginHost.swift")).includes("GeneratedRegistry.pluginTypes")) {
    const names = [...new Set([...hooks.any.ios, ...hooks.backgroundTasks.map((t) => t.plugin)])];
    warnings.push(
      `${names.map((n) => `"${n}"`).join(", ")} use iOS app lifecycle hooks, but this ejected project's ` +
        `PluginHost.swift, WefterPlugin.swift and AppDelegate.swift predate them. Copy them from the iOS template.`,
    );
  }
  return warnings;
}

/** Whether any native source file under `dir` with extension `ext` references `BackgroundBridge`. */
function sourceReferencesBackgroundBridge(dir: string, ext: string): boolean {
  if (!existsSync(dir)) return false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (sourceReferencesBackgroundBridge(path, ext)) return true;
    } else if (entry.name.endsWith(ext) && /\bBackgroundBridge\b/.test(readFileSync(path, "utf-8"))) {
      return true;
    }
  }
  return false;
}

/** Whether `plugin` needs `BackgroundBridge` (via `backgroundMethods` or direct native source references). */
function usesBackgroundBridge(plugin: DiscoveredPlugin): boolean {
  if ((plugin.manifest.backgroundMethods ?? []).length > 0) return true;
  return (
    sourceReferencesBackgroundBridge(join(plugin.packageDir, "android"), ".kt") ||
    sourceReferencesBackgroundBridge(join(plugin.packageDir, "ios"), ".swift")
  );
}

/**
 * Warnings for an ejected project made before `BackgroundBridge`, which background jobs call plugins
 * through: the plugins that use it don't compile without it.
 */
export function ejectedBackgroundWarnings(androidDir: string, iosDir: string, plugins: DiscoveredPlugin[]): string[] {
  const users = plugins.filter(usesBackgroundBridge).map((p) => p.manifest.name);
  if (users.length === 0) return [];
  const missing = [join(androidDir, "BackgroundBridge.kt"), join(iosDir, "BackgroundBridge.swift")]
    .filter((file) => !existsSync(file))
    .map((file) => basename(file));
  if (missing.length === 0) return [];
  return [
    `${users.map((n) => `"${n}"`).join(", ")} ${users.length === 1 ? "needs" : "need"} ${missing.join(" and ")}, which this ejected project doesn't have. Copy ` +
      `${missing.length === 1 ? "it" : "them"} from the templates (add the Swift file to the Xcode project).`,
  ];
}
