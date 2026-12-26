/**
 * The checks `wefter doctor` runs on a project with the Notifications or Push plugin: mistakes in this setup
 * don't stop a build, but leave notifications that look wrong or never arrive.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { mergeIosEntitlements, supportsPlatform } from "@wefterjs/registry-codegen";
import { iosBundleId, loadWefterConfig, pluginsDirPath } from "../config/project-paths.js";
import type { WefterConfig } from "../config/wefter-config-schema.js";
import { nativeFilesFor } from "../native/native-files.js";
import { hasTransparency } from "../native/notification-icon.js";
import { resolveRegisteredPlugins } from "../plugins/registry.js";
import type { CheckResult } from "./checks.js";

const FIREBASE_FILE = "google-services.json";

/** The part of `google-services.json` that says which apps it is for. */
interface GoogleServices {
  project_info?: { project_number?: string; project_id?: string };
  client?: { client_info?: { android_client_info?: { package_name?: string } } }[];
}

/** Checks an environment's Firebase file: listed, readable and made for the environment's app id. */
function checkFirebaseFile(projectDir: string, config: WefterConfig, env: string): CheckResult {
  const name = `Firebase file (${env})`;
  const appId = config.environments[env].appId;
  const file = nativeFilesFor(config, env, "android").find((f) => basename(f) === FIREBASE_FILE);
  if (file === undefined) {
    return {
      name,
      passed: false,
      fix: `download ${FIREBASE_FILE} from the Firebase console and add it to "nativeFiles": { "android": [...] }`,
    };
  }
  const path = resolve(projectDir, file);
  if (!existsSync(path)) return { name, passed: false, fix: `${file} does not exist` };

  let services: GoogleServices;
  try {
    services = JSON.parse(readFileSync(path, "utf-8")) as GoogleServices;
  } catch {
    return { name, passed: false, fix: `${file} is not valid JSON; download it again from the Firebase console` };
  }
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

/** Checks the notification icon Android draws. */
async function checkNotificationIcon(projectDir: string, config: WefterConfig): Promise<CheckResult> {
  const name = "Notification icon";
  const icon = config.notifications?.icon;
  const advice = "a PNG or SVG of your icon's shape on a transparent background";
  if (!icon) {
    return {
      name,
      passed: true,
      warning: true,
      detail: `none, so Android shows a bell; set "notifications.icon" to ${advice}`,
    };
  }
  const path = resolve(projectDir, icon);
  if (!existsSync(path))
    return { name, passed: false, fix: `"notifications.icon" points to ${icon}, which doesn't exist` };
  try {
    if (await hasTransparency(path)) return { name, passed: true, detail: icon };
  } catch {
    return { name, passed: false, fix: `${icon} can't be read as an image; use ${advice}` };
  }
  return { name, passed: false, detail: `${icon} is a filled square on Android`, fix: `use ${advice}` };
}

/**
 * Checks the project's notification and push setup: the icon, and with Push each environment's Firebase file and
 * iOS push entitlement. Empty for a folder without a Wefter project or an app without these plugins.
 */
export async function checkPushSetup(projectDir: string): Promise<CheckResult[]> {
  if (!existsSync(resolve(projectDir, "wefter.config.json"))) return [];
  let config: WefterConfig;
  let plugins;
  try {
    config = loadWefterConfig(projectDir);
    plugins = resolveRegisteredPlugins(pluginsDirPath(projectDir, config), config.plugins);
  } catch (error) {
    return [{ name: "wefter.config.json", passed: false, fix: error instanceof Error ? error.message : String(error) }];
  }
  const has = (name: string) => plugins.some((p) => p.manifest.name === name);
  if (!has("notifications") && !has("push-notification")) return [];

  const results = [await checkNotificationIcon(projectDir, config)];
  if (!has("push-notification")) return results;

  const iosPlugins = plugins.filter((p) => supportsPlatform(p, "ios"));
  for (const [env, values] of Object.entries(config.environments)) {
    results.push(checkFirebaseFile(projectDir, config, env));

    const name = `iOS push entitlement (${env})`;
    try {
      const overrides = { ...config.ios?.entitlements, ...values.ios?.entitlements };
      const present = mergeIosEntitlements(iosPlugins, {}, overrides)["aps-environment"] !== undefined;
      results.push(
        present
          ? {
              name,
              passed: true,
              detail: `the App ID ${iosBundleId(config, env)} also needs Push Notifications turned on in the Apple Developer account`,
            }
          : {
              name,
              passed: false,
              fix: `remove "aps-environment": null from "ios.entitlements" in wefter.config.json`,
            },
      );
    } catch (error) {
      results.push({ name, passed: false, fix: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
