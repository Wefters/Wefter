import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  binaryChecksum,
  binaryIssues,
  binarySize,
  copyAndroidAars,
  copyIosXcframeworks,
  findBinaryClashes,
  pluginBinaries,
} from "../src/plugin-binaries.js";
import { generateNativeDependenciesPackage } from "../src/generate-native-dependencies-package.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wefter-binaries-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function plugin(
  name: string,
  nativeDependencies: Record<string, unknown>,
  files: Record<string, string> = {},
): DiscoveredPlugin {
  const packageDir = join(root, "plugins", name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(packageDir, path)), { recursive: true });
    writeFileSync(join(packageDir, path), content);
  }
  mkdirSync(packageDir, { recursive: true });
  return { packageDir, manifest: PluginManifestSchema.parse({ name, manifestVersion: 4, nativeDependencies }) };
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const XCFRAMEWORK = {
  "libs/VendorSDK.xcframework/Info.plist": "<plist/>",
  "libs/VendorSDK.xcframework/ios-arm64/VendorSDK.framework/VendorSDK": "BIN",
};

describe("binaries", () => {
  it("accepts a plain path or { path, sha256 }", () => {
    const p = plugin("esewa", { android: { aars: ["libs/a.aar", { path: "libs/b.aar", sha256: "A".repeat(64) }] } });
    expect(pluginBinaries(p, "android").map((b) => [b.path, b.sha256])).toEqual([
      ["libs/a.aar", undefined],
      ["libs/b.aar", "a".repeat(64)],
    ]);
  });

  it("computes a file's checksum like shasum, and a folder's from its sorted files", () => {
    const p = plugin("x", {}, { "a.aar": "AAR", ...XCFRAMEWORK });
    expect(binaryChecksum(join(p.packageDir, "a.aar"))).toBe(sha("AAR"));
    const folder = join(p.packageDir, "libs/VendorSDK.xcframework");
    expect(binaryChecksum(folder)).toBe(
      sha(`Info.plist\0${sha("<plist/>")}\nios-arm64/VendorSDK.framework/VendorSDK\0${sha("BIN")}\n`),
    );
    expect(binarySize(folder)).toBe("<plist/>".length + "BIN".length);
  });

  it("passes valid binaries with matching checksums", () => {
    const p = plugin(
      "esewa",
      {
        android: { aars: [{ path: "libs/esewa.aar", sha256: sha("AAR") }] },
        ios: { xcframeworks: ["libs/VendorSDK.xcframework"] },
      },
      { "libs/esewa.aar": "AAR", ...XCFRAMEWORK },
    );
    expect(binaryIssues(p)).toEqual([]);
  });

  it("reports paths outside the package, wrong extensions, missing files, wrong kinds and checksum mismatches", () => {
    const p = plugin(
      "bad",
      {
        android: {
          aars: [
            "../elsewhere.aar",
            "libs/sdk.jar",
            "libs/missing.aar",
            "libs/folder.aar",
            { path: "libs/ok.aar", sha256: "0".repeat(64) },
          ],
        },
        ios: { xcframeworks: ["libs/File.xcframework"] },
      },
      { "libs/sdk.jar": "", "libs/folder.aar/x": "", "libs/ok.aar": "AAR", "libs/File.xcframework": "" },
    );
    const issues = binaryIssues(p);
    expect(issues).toHaveLength(6);
    expect(issues[0]).toContain('"../elsewhere.aar" must be a path inside the plugin package');
    expect(issues[1]).toContain('"libs/sdk.jar" must end in .aar');
    expect(issues[2]).toContain('"libs/missing.aar" doesn\'t exist');
    expect(issues[3]).toContain('"libs/folder.aar" is a folder');
    expect(issues[4]).toContain(`has SHA-256 ${sha("AAR")}, but plugin.json expects ${"0".repeat(64)}`);
    expect(issues[5]).toContain('"libs/File.xcframework" is a file');
  });

  it("rejects a checksum that isn't 64 hex characters", () => {
    expect(
      PluginManifestSchema.safeParse({
        name: "x",
        nativeDependencies: { android: { aars: [{ path: "a.aar", sha256: "abc" }] } },
      }).success,
    ).toBe(false);
  });

  it("finds two plugins shipping the same framework name or .aar file name", () => {
    const a = plugin("a", { android: { aars: ["libs/sdk.aar"] }, ios: { xcframeworks: ["libs/Vendor.xcframework"] } });
    const b = plugin("b", { android: { aars: ["other/sdk.aar"] }, ios: { xcframeworks: ["x/Vendor.xcframework"] } });
    expect(findBinaryClashes([a, b], [a, b])).toEqual([
      'Plugins "a" and "b" both ship the Android library "sdk.aar".',
      'Plugins "a" and "b" both ship the iOS framework "Vendor".',
    ]);
  });

  it("copies .aar files into app/libs/plugins/<plugin>/, replacing earlier copies", () => {
    const p = plugin("esewa", { android: { aars: ["libs/esewa.aar"] } }, { "libs/esewa.aar": "AAR" });
    const appModule = join(root, "app");
    mkdirSync(join(appModule, "libs/plugins/old"), { recursive: true });
    mkdirSync(join(appModule, "libs/own"), { recursive: true });

    expect(copyAndroidAars([p], appModule)).toEqual(["libs/plugins/esewa/esewa.aar"]);
    expect(readFileSync(join(appModule, "libs/plugins/esewa/esewa.aar"), "utf-8")).toBe("AAR");
    expect(existsSync(join(appModule, "libs/plugins/old"))).toBe(false);
    expect(existsSync(join(appModule, "libs/own"))).toBe(true);
  });

  it("copies .xcframeworks into the package and adds binary targets to Package.swift", () => {
    const p = plugin("khalti", { ios: { xcframeworks: ["libs/VendorSDK.xcframework"] } }, XCFRAMEWORK);
    const packageDir = join(root, "NativeDependencies");

    const targets = copyIosXcframeworks([p], packageDir);

    expect(targets).toEqual([{ name: "VendorSDK", path: "Binaries/khalti/VendorSDK.xcframework" }]);
    expect(existsSync(join(packageDir, "Binaries/khalti/VendorSDK.xcframework/Info.plist"))).toBe(true);
    const swift = generateNativeDependenciesPackage([p], targets);
    expect(swift).toContain('                "VendorSDK",\n            ]');
    expect(swift).toContain(
      '        ),\n        .binaryTarget(name: "VendorSDK", path: "Binaries/khalti/VendorSDK.xcframework"),\n    ]',
    );
  });
});
