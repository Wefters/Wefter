import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { checkPushSetup } from "../src/doctor/push-checks.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wefter-push-checks-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function writePlugin(name: string, fields: Record<string, unknown> = {}): void {
  const pluginDir = join(dir, "node_modules", name);
  mkdirSync(join(pluginDir, "ios"), { recursive: true });
  mkdirSync(join(pluginDir, "android"), { recursive: true });
  writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ name, manifestVersion: 6, ...fields }));
}

function writeProject(plugins: string[], fields: Record<string, unknown> = {}): void {
  const environments = { development: { appId: "com.example.dev", appName: "Example" } };
  writeFileSync(join(dir, "wefter.config.json"), JSON.stringify({ plugins, environments, ...fields }));
}

function writeFirebase(packageName: string, projectNumber = "123456"): void {
  const client = [{ client_info: { android_client_info: { package_name: packageName } } }];
  const services = { project_info: { project_number: projectNumber, project_id: "example" }, client };
  writeFileSync(join(dir, "google-services.json"), JSON.stringify(services));
}

const byName = async () => Object.fromEntries((await checkPushSetup(dir)).map((r) => [r.name, r]));
const nativeFiles = { android: ["google-services.json"] };

describe("checkPushSetup", () => {
  it("says nothing outside a project or without these plugins", async () => {
    expect(await checkPushSetup(dir)).toEqual([]);
    writePlugin("camera");
    writeProject(["camera"]);
    expect(await checkPushSetup(dir)).toEqual([]);
  });

  it("only looks at the icon for an app without Push", async () => {
    writePlugin("notifications");
    writeProject(["notifications"]);
    const results = await checkPushSetup(dir);
    expect(results.map((r) => r.name)).toEqual(["Notification icon"]);
    expect(results[0]).toMatchObject({ passed: true, warning: true });
  });

  describe("with Push", () => {
    beforeEach(() => {
      writePlugin("notifications");
      writePlugin("push-notification", { ios: { entitlements: { "aps-environment": "development" } } });
    });

    it("passes a complete setup", async () => {
      await sharp({ create: { width: 48, height: 48, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .png()
        .toFile(join(dir, "icon.png"));
      writeFirebase("com.example.dev");
      writeProject(["notifications", "push-notification"], { nativeFiles, notifications: { icon: "icon.png" } });
      const results = await checkPushSetup(dir);
      expect(results).toHaveLength(3);
      expect(results.every((r) => r.passed && !r.warning)).toBe(true);
    });

    it("finds a missing Firebase file, one for another app, and a placeholder", async () => {
      writeProject(["notifications", "push-notification"]);
      expect((await byName())["Firebase file (development)"]).toMatchObject({ passed: false });

      writeProject(["notifications", "push-notification"], { nativeFiles });
      writeFirebase("com.example.other");
      const other = (await byName())["Firebase file (development)"];
      expect(other.passed).toBe(false);
      expect(other.fix).toContain("com.example.dev");

      writeFirebase("com.example.dev", "000000");
      const placeholder = (await byName())["Firebase file (development)"];
      expect(placeholder).toMatchObject({ passed: true, warning: true });
    });

    it("finds a push entitlement the app removed", async () => {
      writeProject(["notifications", "push-notification"], {
        nativeFiles,
        ios: { entitlements: { "aps-environment": null } },
      });
      expect((await byName())["iOS push entitlement (development)"].passed).toBe(false);
    });
  });
});
