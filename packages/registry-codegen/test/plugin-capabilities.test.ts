import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pluginCapabilities } from "../src/plugin-capabilities.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wefter-capabilities-"));
});
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("pluginCapabilities", () => {
  it("lists what a plugin asks for on each platform it supports, sorted, without versions", () => {
    mkdirSync(join(root, "android"));
    mkdirSync(join(root, "ios"));
    writeFileSync(
      join(root, "android/AcmePushPlugin.kt"),
      "class AcmePushPlugin {\n  companion object {\n    fun onApplicationCreate(app: Application) {}\n  }\n}\n",
    );
    writeFileSync(
      join(root, "ios/AcmePushPlugin.swift"),
      "final class AcmePushPlugin: WefterPlugin {\n  override class func appDidFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) throws {}\n}\n",
    );
    const manifest = PluginManifestSchema.parse({
      name: "acme-push",
      manifestVersion: 5,
      permissions: { android: ["android.permission.POST_NOTIFICATIONS"], ios: { NSCameraUsageDescription: "x" } },
      nativeDependencies: {
        android: {
          gradle: ["com.example:lib:1.0.0"],
          repositories: [{ url: "https://maven.acme.example" }],
          gradlePlugins: [{ id: "com.google.gms.google-services", version: "4.4.2" }],
          aars: ["libs/acme.aar"],
        },
      },
      android: {
        manifestEntries: [{ type: "service", name: ".AcmePushService", exported: false }],
        queries: { packages: ["com.acme.wallet"] },
      },
      ios: {
        entitlements: { "aps-environment": "development" },
        infoPlist: { UIBackgroundModes: ["remote-notification"], AcmeKey: "abc" },
        backgroundTasks: ["dev.acme.refresh"],
      },
    });

    expect(pluginCapabilities({ manifest, packageDir: root })).toEqual([
      "Android app hook: onApplicationCreate",
      "Android permission: android.permission.POST_NOTIFICATIONS",
      "Android sees app: com.acme.wallet",
      "Android service: .AcmePushService",
      "Gradle plugin: com.google.gms.google-services",
      "Maven repository: https://maven.acme.example",
      "Prebuilt library: libs/acme.aar",
      "iOS Info.plist key: AcmeKey",
      "iOS app hook: appDidFinishLaunching",
      "iOS background mode: remote-notification",
      "iOS background task: dev.acme.refresh",
      "iOS entitlement: aps-environment",
      "iOS permission: NSCameraUsageDescription",
    ]);
  });

  it("leaves out platforms the plugin doesn't support", () => {
    mkdirSync(join(root, "android"));
    const manifest = PluginManifestSchema.parse({
      name: "acme",
      permissions: { android: ["android.permission.VIBRATE"], ios: { NSCameraUsageDescription: "x" } },
    });
    expect(pluginCapabilities({ manifest, packageDir: root })).toEqual([
      "Android permission: android.permission.VIBRATE",
    ]);
  });
});
