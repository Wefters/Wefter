import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkPluginCompatibility,
  featuresNeedingManifestVersion,
  manifestCompatibilityIssues,
  supportedPlatforms,
} from "../src/plugin-compatibility.js";
import { PluginManifestSchema, LATEST_MANIFEST_VERSION } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A plugin whose folder has the given platform folders and whose manifest has the given extra fields. */
function plugin(fields: Record<string, unknown>, folders: string[] = ["android", "ios"]): DiscoveredPlugin {
  const packageDir = mkdtempSync(join(tmpdir(), "wefter-compat-"));
  dirs.push(packageDir);
  for (const folder of folders) mkdirSync(join(packageDir, folder));
  return { packageDir, manifest: PluginManifestSchema.parse({ name: "camera", ...fields }) };
}

describe("supportedPlatforms", () => {
  it("detects platforms from the android/ and ios/ folders when platforms is not given", () => {
    expect(supportedPlatforms(plugin({}, ["android", "ios"]))).toEqual(["android", "ios"]);
    expect(supportedPlatforms(plugin({}, ["ios"]))).toEqual(["ios"]);
  });

  it("uses the declared platforms over the folders", () => {
    expect(supportedPlatforms(plugin({ platforms: ["ios"] }, ["android", "ios"]))).toEqual(["ios"]);
  });
});

describe("manifestCompatibilityIssues", () => {
  it("accepts the current manifest version and a valid range", () => {
    const { manifest } = plugin({ manifestVersion: LATEST_MANIFEST_VERSION, wefter: ">=1.0 <2" });
    expect(manifestCompatibilityIssues(manifest)).toEqual([]);
  });

  it("asks for a newer CLI for a manifest version it doesn't know", () => {
    const { manifest } = plugin({ manifestVersion: LATEST_MANIFEST_VERSION + 1 });
    const [issue] = manifestCompatibilityIssues(manifest);
    expect(issue).toContain('Plugin "camera"');
    expect(issue).toContain("needs a newer Wefter CLI");
  });

  it("rejects a range that isn't semver", () => {
    const { manifest } = plugin({ wefter: "one point three" });
    expect(manifestCompatibilityIssues(manifest)[0]).toContain('invalid "wefter" range "one point three"');
  });
});

describe("checkPluginCompatibility", () => {
  it("fails when a plugin another one requires is missing", () => {
    const push = plugin({ name: "push", manifestVersion: 6, wefter: ">=1.0 <2", requires: ["notifications"] });
    const { errors } = checkPluginCompatibility([push], "1.4.2");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Plugin "push" needs the plugin "notifications"');

    const notifications = plugin({ name: "notifications", wefter: ">=1.0 <2" });
    expect(checkPluginCompatibility([push, notifications], "1.4.2").errors).toEqual([]);
  });

  it("needs format 6 for requires", () => {
    const { manifest } = plugin({ requires: ["notifications"] });
    expect(featuresNeedingManifestVersion(manifest)).toEqual([{ feature: "requires", version: 6 }]);
  });

  it("passes a plugin whose range includes the CLI version", () => {
    const result = checkPluginCompatibility([plugin({ wefter: ">=1.0 <2" })], "1.4.2");
    expect(result).toEqual({ errors: [], warnings: [] });
  });

  it("fails a plugin whose range excludes the CLI version, naming the plugin and both versions", () => {
    const { errors } = checkPluginCompatibility([plugin({ wefter: ">=2.0 <3" })], "1.4.2");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Plugin "camera"');
    expect(errors[0]).toContain(">=2.0 <3");
    expect(errors[0]).toContain("1.4.2");
  });

  it("matches a pre-release CLI against the range like its release", () => {
    expect(checkPluginCompatibility([plugin({ wefter: ">=1.4 <2" })], "1.4.0-beta.1").errors).toEqual([]);
  });

  it("allows plugins without a range, with one warning naming all of them", () => {
    const result = checkPluginCompatibility(
      [plugin({ name: "camera" }), plugin({ name: "maps" }), plugin({ name: "haptics", wefter: "^1.0.0" })],
      "1.0.3",
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      'Plugins "camera", "maps" don\'t say which Wefter CLI versions they work with ("wefter" in plugin.json).',
    ]);
  });

  it("fails an unknown manifest version without also reporting the range", () => {
    const { errors } = checkPluginCompatibility(
      [plugin({ manifestVersion: LATEST_MANIFEST_VERSION + 1, wefter: ">=9 <10" })],
      "1.0.0",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("needs a newer Wefter CLI");
  });

  it("fails two plugins with the same bridge name", () => {
    const first = plugin({ name: "storage", wefter: "^1.0.0" });
    const second = plugin({ name: "storage", wefter: "^1.0.0" });
    const { errors } = checkPluginCompatibility([first, second], "1.0.0");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('2 plugins use the bridge name "storage"');
    expect(errors[0]).toContain(first.packageDir);
    expect(errors[0]).toContain(second.packageDir);
  });

  it("warns about a plugin that leaves out a platform", () => {
    const { warnings } = checkPluginCompatibility([plugin({ wefter: "^1.0.0", platforms: ["android"] })], "1.0.0");
    expect(warnings).toEqual(['Plugin "camera" doesn\'t support ios: its methods reject with UNKNOWN_PLUGIN there.']);
  });

  it("warns about plugin.json keys this CLI doesn't know", () => {
    const withTypo = {
      ...plugin({ wefter: "^1.0.0" }),
      unknownKeys: [{ path: "permisions", suggestion: "permissions" }],
    };
    expect(checkPluginCompatibility([withTypo], "1.0.0").warnings).toEqual([
      'Plugin "camera": plugin.json key "permisions" is not known to this Wefter CLI and is ignored (did you mean "permissions"?).',
    ]);
  });
});

describe("featuresNeedingManifestVersion", () => {
  it("lists the fields that need format 2, and nothing for format 1 fields", () => {
    expect(featuresNeedingManifestVersion(plugin({}).manifest)).toEqual([]);
    expect(
      featuresNeedingManifestVersion(
        plugin({
          manifestVersion: 2,
          ios: { entitlements: { "aps-environment": "development" } },
          android: {
            manifestEntries: [
              { type: "activity", name: ".A" },
              { type: "receiver", name: ".R", metaData: [{ name: "k", value: "v" }] },
            ],
          },
        }).manifest,
      ),
    ).toEqual([
      { feature: "ios.entitlements", version: 2 },
      { feature: 'a "receiver" manifest entry', version: 2 },
      { feature: "manifest entry metaData", version: 2 },
    ]);
  });

  it("lists the fields and resource folders that need format 3", () => {
    const withAll = plugin({
      manifestVersion: 3,
      ios: { infoPlist: { UIBackgroundModes: ["fetch"] } },
      android: { metaData: [{ name: "k", value: "v" }], queries: { intents: [{ action: "VIEW" }] } },
    });
    mkdirSync(join(withAll.packageDir, "resources", "ios"), { recursive: true });
    writeFileSync(join(withAll.packageDir, "resources", "ios", "push_chime.caf"), "");
    expect(featuresNeedingManifestVersion(withAll.manifest)).toEqual([
      { feature: "ios.infoPlist", version: 3 },
      { feature: "android.metaData", version: 3 },
      { feature: "android.queries", version: 3 },
    ]);
    expect(featuresNeedingManifestVersion(withAll.manifest, withAll.packageDir)).toContainEqual({
      feature: "resources/ios/",
      version: 3,
    });
  });

  it("makes checkPluginCompatibility fail resources with an older format", () => {
    const old = plugin({ manifestVersion: 2, wefter: "^1.0.0" });
    mkdirSync(join(old.packageDir, "resources", "android", "raw"), { recursive: true });
    writeFileSync(join(old.packageDir, "resources", "android", "raw", "camera_x.wav"), "");
    expect(checkPluginCompatibility([old], "1.0.0").errors[0]).toContain(
      'uses resources/android/, which needs "manifestVersion": 3',
    );
  });
});
