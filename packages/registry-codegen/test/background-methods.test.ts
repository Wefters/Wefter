import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateRegistryKotlin } from "../src/codegen-android.js";
import { generateRegistrySwift } from "../src/codegen-ios.js";
import { featuresNeedingManifestVersion } from "../src/plugin-compatibility.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import { validatePluginDirectory } from "../src/validate-plugin.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wefter-background-methods-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const KOTLIN = `package dev.wefter.bridge

import org.json.JSONObject

class StorePlugin(context: android.content.Context, dispatcher: BridgeDispatcher) : WefterPlugin(context, dispatcher) {
    @WefterMethod
    fun get(payload: JSONObject, callback: (Result<Any>) -> Unit) {}
    @WefterMethod
    fun pick(payload: JSONObject, callback: (Result<Any>) -> Unit) {}
}
`;

const SWIFT = `import Foundation

final class StorePlugin: WefterPlugin {
    // @WefterMethod
    func get(payload: [String: Any], callback: @escaping (Result<Any, Error>) -> Void) throws {}
    // @WefterMethod
    func pick(payload: [String: Any], callback: @escaping (Result<Any, Error>) -> Void) throws {}
}
`;

/** Writes the "store" plugin and returns it as `wefter sync` finds it. */
function writeStore(fields: Record<string, unknown>, kotlin = KOTLIN) {
  const packageDir = join(root, "store");
  const json = { name: "store", manifestVersion: 6, methods: ["get", "pick"], ...fields };
  mkdirSync(join(packageDir, "android"), { recursive: true });
  mkdirSync(join(packageDir, "ios"), { recursive: true });
  writeFileSync(join(packageDir, "plugin.json"), JSON.stringify(json));
  writeFileSync(join(packageDir, "android/StorePlugin.kt"), kotlin);
  writeFileSync(join(packageDir, "ios/StorePlugin.swift"), SWIFT);
  return { packageDir, manifest: PluginManifestSchema.parse(json) };
}

describe("backgroundMethods", () => {
  it("lists only the declared methods in both registries and creates the plugin without a screen", () => {
    const plugin = writeStore({ backgroundMethods: ["get"] });

    const kotlin = generateRegistryKotlin(
      [plugin],
      "com.example.app",
      new Map([["store", validatePluginDirectory(plugin.packageDir).extraction!]]),
    );
    expect(kotlin).toContain('"store" to setOf("get"),');
    expect(kotlin).toContain('"store" -> StorePluginDispatch(StorePlugin(context, dispatcher))');

    const swift = generateRegistrySwift(
      [plugin],
      new Map([["store", validatePluginDirectory(plugin.packageDir).iosExtraction!]]),
    );
    expect(swift).toContain('"store": ["get"],');
    expect(swift).toContain("StorePlugin(dispatcher: dispatcher, viewController: nil)");
  });

  it("leaves plugins without background methods out", () => {
    const plugin = writeStore({});
    expect(generateRegistryKotlin([plugin], "com.example.app")).toContain(
      "val backgroundMethods: Map<String, Set<String>> = mapOf()",
    );
    expect(generateRegistrySwift([plugin])).toContain("static let backgroundMethods: [String: Set<String>] = [:]");
  });

  it("needs plugin.json format 6", () => {
    const { manifest } = writeStore({ backgroundMethods: ["get"] });
    expect(featuresNeedingManifestVersion(manifest)).toEqual([{ feature: "backgroundMethods", version: 6 }]);
  });

  it("accepts methods the plugin has", () => {
    expect(validatePluginDirectory(writeStore({ backgroundMethods: ["get"] }).packageDir).issues).toEqual([]);
  });

  it("rejects a method that isn't in methods", () => {
    const { packageDir } = writeStore({ backgroundMethods: ["gte"] });
    expect(validatePluginDirectory(packageDir).issues).toContain(
      'plugin.json lists "gte" in "backgroundMethods" but not in "methods".',
    );
  });

  it("rejects an Android class the shell can't create without a screen", () => {
    const old = KOTLIN.replace(") : WefterPlugin(context, dispatcher)", ")");
    const { packageDir } = writeStore({ backgroundMethods: ["get"] }, old);
    expect(validatePluginDirectory(packageDir).issues.join("\n")).toContain("StorePlugin must extend WefterPlugin");
  });
});
