import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scanPlugins } from "../src/scan-plugins.js";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "../src/__fixtures__");

describe("scanPlugins", () => {
  it("reads a minimal well-formed plugin.json and fills in schema defaults", () => {
    const [discovered] = scanPlugins(fixturesDir, ["valid-plugin"]);

    expect(discovered.manifest).toEqual({
      name: "valid-plugin",
      manifestVersion: 1,
      permissions: { android: [], ios: {} },
      nativeDependencies: {},
      requiredFiles: { android: [], ios: [] },
      android: { manifestEntries: [], metaData: [], queries: { packages: [], intents: [] } },
      ios: { entitlements: {}, infoPlist: {}, backgroundTasks: [] },
      methods: [],
      backgroundMethods: [],
      requires: [],
      hooks: [],
      events: [],
    });
  });

  it("reads a fully populated plugin.json", () => {
    const [discovered] = scanPlugins(fixturesDir, ["full-plugin"]);

    expect(discovered.manifest).toEqual({
      name: "full-plugin",
      manifestVersion: 1,
      permissions: { android: ["android.permission.CAMERA"], ios: {} },
      nativeDependencies: {
        android: { gradle: ["com.google.zxing:core:3.5.3"], aars: [], repositories: [], gradlePlugins: [] },
      },
      requiredFiles: { android: [], ios: [] },
      android: { manifestEntries: [], metaData: [], queries: { packages: [], intents: [] } },
      ios: { entitlements: {}, infoPlist: {}, backgroundTasks: [] },
      methods: ["scan", "cancel"],
      backgroundMethods: [],
      requires: [],
      hooks: ["onActivityResult"],
      events: ["result", "error"],
    });
  });

  it("throws referencing the offending package name for an invalid manifest", () => {
    expect(() => scanPlugins(fixturesDir, ["invalid-plugin"])).toThrow(/invalid-plugin/);
  });

  it("skips a listed package that has no plugin.json instead of crashing", () => {
    expect(scanPlugins(fixturesDir, ["does-not-exist"])).toEqual([]);
  });

  it("discovers multiple well-formed packages in one call", () => {
    const discovered = scanPlugins(fixturesDir, ["valid-plugin", "full-plugin"]);

    expect(discovered.map((p) => p.manifest.name)).toEqual(["valid-plugin", "full-plugin"]);
  });

  it("records plugin.json keys the schema doesn't know, and leaves them out of the manifest", () => {
    const dir = mkdtempSync(join(tmpdir(), "wefter-scan-"));
    try {
      mkdirSync(join(dir, "typo-plugin"));
      writeFileSync(join(dir, "typo-plugin/plugin.json"), JSON.stringify({ name: "typo-plugin", mehtods: ["a"] }));

      const [discovered] = scanPlugins(dir, ["typo-plugin"]);

      expect(discovered.unknownKeys).toEqual([{ path: "mehtods", suggestion: "methods" }]);
      expect(discovered.manifest).not.toHaveProperty("mehtods");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves unknownKeys out when every key is known", () => {
    const [discovered] = scanPlugins(fixturesDir, ["full-plugin"]);
    expect(discovered).not.toHaveProperty("unknownKeys");
  });
});
