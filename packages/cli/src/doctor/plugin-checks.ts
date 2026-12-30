/**
 * Generic `wefter doctor` checks declared by plugins in `plugin.json`'s `"doctor"` array.
 * Checks are purely declarative (no arbitrary code execution) and verify native files, config assets,
 * iOS entitlements, and Info.plist keys per environment.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  mergeIosEntitlements,
  mergeIosInfoPlistKeys,
  supportsPlatform,
  type DiscoveredPlugin,
  type DoctorCheck,
} from "@wefterjs/registry-codegen";
import { iosBundleId, loadWefterConfig, pluginsDirPath } from "../config/project-paths.js";
import type { WefterConfig } from "../config/wefter-config-schema.js";
import { nativeFilesFor } from "../native/native-files.js";
import { hasTransparency } from "../native/notification-icon.js";
import { resolveRegisteredPlugins } from "../plugins/registry.js";
import type { CheckResult } from "./checks.js";

/** The part of `google-services.json` that says which apps it is for. */
interface GoogleServices {
  project_info?: { project_number?: string; project_id?: string };
  client?: { client_info?: { android_client_info?: { package_name?: string } } }[];
}

/** Reads a dotted path (e.g. `"notifications.icon"`) from an object. */
function getConfigPath(root: unknown, dottedPath: string): unknown {
  let current: unknown = root;
  for (const segment of dottedPath.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Evaluates a `nativeFile` declarative check for a single environment. */
function runNativeFileCheck(
  projectDir: string,
  config: WefterConfig,
  env: string,
  check: Extract<DoctorCheck, { type: "nativeFile" }>,
): CheckResult {
  const name = `${check.label} (${env})`;
  const file = nativeFilesFor(config, env, check.platform).find((f) => basename(f) === check.file);
  if (file === undefined) {
    return {
      name,
      passed: false,
      fix: check.fix ?? `add ${check.file} to "nativeFiles": { "${check.platform}": [...] }`,
    };
  }
  const path = resolve(projectDir, file);
  if (!existsSync(path)) return { name, passed: false, fix: `${file} does not exist` };

  if (!check.validator) return { name, passed: true, detail: file };

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return { name, passed: false, fix: `${file} is not valid JSON` };
  }

  if (check.validator === "json") {
    return { name, passed: true, detail: file };
  }

  const appId = config.environments[env].appId;
  const services = parsed as GoogleServices;
  const apps = (services.client ?? []).map((c) => c.client_info?.android_client_info?.package_name).filter(Boolean);
  if (!apps.includes(appId)) {
    return {
      name,
      passed: false,
      detail: `${file} is for ${apps.join(", ") || "no Android app"}`,
      fix: `add an Android app with the package name ${appId} to the Firebase project and download the file again`,
    };
  }
  if (/^0*$/.test(services.project_info?.project_number ?? "")) {
    return {
      name,
      passed: true,
      warning: true,
      detail: `${file} is a placeholder, so Push.register() fails on Android; replace it with your project's file`,
    };
  }
  return { name, passed: true, detail: `${services.project_info?.project_id ?? file} for ${appId}` };
}

/** Evaluates a `configAsset` declarative check against `wefter.config.json`. */
async function runConfigAssetCheck(
  projectDir: string,
  config: WefterConfig,
  check: Extract<DoctorCheck, { type: "configAsset" }>,
): Promise<CheckResult> {
  const raw = getConfigPath(config, check.path);
  const asset = typeof raw === "string" && raw.length > 0 ? raw : undefined;
  if (!asset) {
    if (check.missingWarning) {
      return { name: check.label, passed: true, warning: true, detail: check.missingWarning };
    }
    return {
      name: check.label,
      passed: false,
      fix: check.fix ?? `set "${check.path}" in wefter.config.json`,
    };
  }
  const path = resolve(projectDir, asset);
  if (!existsSync(path)) {
    return { name: check.label, passed: false, fix: `"${check.path}" points to ${asset}, which doesn't exist` };
  }
  if (check.rule === "transparentImage") {
    try {
      if (await hasTransparency(path)) return { name: check.label, passed: true, detail: asset };
    } catch {
      return { name: check.label, passed: false, fix: `${asset} can't be read as an image; ${check.fix ?? ""}`.trim() };
    }
    return {
      name: check.label,
      passed: false,
      detail: `${asset} is a filled square on Android`,
      fix: check.fix ?? `use an image with a transparent background`,
    };
  }
  return { name: check.label, passed: true, detail: asset };
}

/** Evaluates an `entitlement` declarative check for a single environment. */
function runEntitlementCheck(
  config: WefterConfig,
  env: string,
  iosPlugins: DiscoveredPlugin[],
  check: Extract<DoctorCheck, { type: "entitlement" }>,
): CheckResult {
  const name = `${check.label} (${env})`;
  const values = config.environments[env];
  try {
    const overrides = { ...config.ios?.entitlements, ...values.ios?.entitlements };
    const present = mergeIosEntitlements(iosPlugins, {}, overrides)[check.key] !== undefined;
    if (present) {
      const detail = check.detail?.replace(/\{bundleId\}/g, iosBundleId(config, env));
      return detail ? { name, passed: true, detail } : { name, passed: true };
    }
    return {
      name,
      passed: false,
      fix: check.fix ?? `remove "${check.key}": null from "ios.entitlements" in wefter.config.json`,
    };
  } catch (error) {
    return { name, passed: false, fix: error instanceof Error ? error.message : String(error) };
  }
}

/** Evaluates an `infoPlistKey` declarative check for a single environment. */
function runInfoPlistKeyCheck(
  config: WefterConfig,
  env: string,
  iosPlugins: DiscoveredPlugin[],
  check: Extract<DoctorCheck, { type: "infoPlistKey" }>,
): CheckResult {
  const name = `${check.label} (${env})`;
  try {
    const overrides = config.ios?.infoPlist ?? {};
    const merged = mergeIosInfoPlistKeys(iosPlugins, overrides);
    if (merged[check.key] !== undefined) return { name, passed: true };
    return {
      name,
      passed: false,
      fix: check.fix ?? `set "ios.infoPlist.${check.key}" in wefter.config.json`,
    };
  } catch (error) {
    return { name, passed: false, fix: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Runs all declarative `doctor` checks declared by the project's registered plugins.
 * Empty for a folder without a `wefter.config.json` or when no plugins declare `doctor` checks.
 */
export async function runPluginDoctorChecks(projectDir: string): Promise<CheckResult[]> {
  if (!existsSync(resolve(projectDir, "wefter.config.json"))) return [];
  let config: WefterConfig;
  let plugins: DiscoveredPlugin[];
  try {
    config = loadWefterConfig(projectDir);
    plugins = resolveRegisteredPlugins(pluginsDirPath(projectDir, config), config.plugins);
  } catch (error) {
    return [{ name: "wefter.config.json", passed: false, fix: error instanceof Error ? error.message : String(error) }];
  }

  const iosPlugins = plugins.filter((p) => supportsPlatform(p, "ios"));
  const results: CheckResult[] = [];
  for (const plugin of plugins) {
    for (const check of plugin.manifest.doctor ?? []) {
      if (check.type === "configAsset") {
        results.push(await runConfigAssetCheck(projectDir, config, check));
      } else {
        for (const env of Object.keys(config.environments)) {
          if (check.type === "nativeFile") results.push(runNativeFileCheck(projectDir, config, env, check));
          else if (check.type === "entitlement") results.push(runEntitlementCheck(config, env, iosPlugins, check));
          else if (check.type === "infoPlistKey") results.push(runInfoPlistKeyCheck(config, env, iosPlugins, check));
        }
      }
    }
  }
  return results;
}
