/**
 * What a plugin is allowed to do in the app, as one readable line per capability: permissions,
 * entitlements, `Info.plist` keys, Android components and package visibility, extra Maven repositories,
 * prebuilt libraries, Gradle plugins, app lifecycle hooks and background tasks.
 *
 * `wefter add` shows the list before adding a plugin, and `wefter sync` keeps it in
 * `wefter.capabilities.lock.json` so a plugin update that asks for more is noticed, like an app store
 * showing new permissions on update. Versions are left out on purpose, so an ordinary upgrade doesn't
 * count as new.
 */

import { readPluginKotlinSource } from "./read-kotlin-source.js";
import { readPluginSwiftSource } from "./read-swift-source.js";
import { extractAndroidAppHooks, extractIosAppHooks } from "./lifecycle-hooks.js";
import { pluginBinaries } from "./plugin-binaries.js";
import { supportsPlatform } from "./plugin-compatibility.js";
import type { DiscoveredPlugin } from "./scan-plugins.js";

/**
 * The capabilities a plugin asks for, sorted and without repeats. Native source is scanned for app
 * lifecycle hooks on the platforms the plugin supports.
 */
export function pluginCapabilities(plugin: DiscoveredPlugin): string[] {
  const { manifest } = plugin;
  const android = supportsPlatform(plugin, "android");
  const ios = supportsPlatform(plugin, "ios");
  const capabilities: string[] = [];

  if (android) {
    for (const permission of manifest.permissions?.android ?? [])
      capabilities.push(`Android permission: ${permission}`);
    for (const entry of manifest.android?.manifestEntries ?? []) {
      capabilities.push(`Android ${entry.type}: ${entry.name}${entry.exported ? " (exported)" : ""}`);
    }
    for (const name of manifest.android?.queries?.packages ?? []) capabilities.push(`Android sees app: ${name}`);
    for (const intent of manifest.android?.queries?.intents ?? []) {
      capabilities.push(`Android sees apps handling: ${intent.action}`);
    }
    const deps = manifest.nativeDependencies?.android;
    for (const repository of deps?.repositories ?? []) capabilities.push(`Maven repository: ${repository.url}`);
    for (const gradlePlugin of deps?.gradlePlugins ?? []) capabilities.push(`Gradle plugin: ${gradlePlugin.id}`);
    for (const binary of pluginBinaries(plugin, "android")) capabilities.push(`Prebuilt library: ${binary.path}`);
    for (const hook of extractAndroidAppHooks(readPluginKotlinSource(plugin.packageDir))) {
      capabilities.push(`Android app hook: ${hook}`);
    }
  }

  if (ios) {
    for (const key of Object.keys(manifest.permissions?.ios ?? {})) capabilities.push(`iOS permission: ${key}`);
    for (const key of Object.keys(manifest.ios?.entitlements ?? {})) capabilities.push(`iOS entitlement: ${key}`);
    for (const [key, value] of Object.entries(manifest.ios?.infoPlist ?? {})) {
      if (key === "UIBackgroundModes" && Array.isArray(value)) {
        for (const mode of value) capabilities.push(`iOS background mode: ${String(mode)}`);
      } else {
        capabilities.push(`iOS Info.plist key: ${key}`);
      }
    }
    for (const id of manifest.ios?.backgroundTasks ?? []) capabilities.push(`iOS background task: ${id}`);
    for (const binary of pluginBinaries(plugin, "ios")) capabilities.push(`Prebuilt library: ${binary.path}`);
    for (const hook of extractIosAppHooks(readPluginSwiftSource(plugin.packageDir))) {
      capabilities.push(`iOS app hook: ${hook}`);
    }
  }

  return [...new Set(capabilities)].sort();
}
