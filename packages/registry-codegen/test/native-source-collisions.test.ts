import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  extractTopLevelTypeNames,
  findNativeSourceCollisions,
  unprefixedTypeNames,
} from "../src/native-source-collisions.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A plugin package holding the given files, by path relative to the package. */
function plugin(name: string, files: Record<string, string>): DiscoveredPlugin {
  const packageDir = mkdtempSync(join(tmpdir(), "wefter-collide-"));
  dirs.push(packageDir);
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(packageDir, path)), { recursive: true });
    writeFileSync(join(packageDir, path), contents);
  }
  return { packageDir, manifest: PluginManifestSchema.parse({ name }) };
}

describe("extractTopLevelTypeNames (Kotlin)", () => {
  it("finds classes, objects, interfaces and modified declarations at the top level", () => {
    const source = `
package dev.wefter.bridge

@Suppress("unused")
class CameraPlugin(context: Context) : WefterPlugin(context) {
    companion object { const val TAG = "x" }
    class Nested
    private object Hidden
}
data class CameraResult(val ok: Boolean)
enum class CameraMode { FRONT, BACK }
sealed interface CameraEvent
internal object CameraCache
fun interface CameraCallback { fun call() }
typealias CameraMap = Map<String, Any>
`;
    expect(extractTopLevelTypeNames(source, "android")).toEqual([
      "CameraPlugin",
      "CameraResult",
      "CameraMode",
      "CameraEvent",
      "CameraCache",
      "CameraCallback",
      "CameraMap",
    ]);
  });

  it("leaves out private top-level types, which can't clash across files", () => {
    expect(extractTopLevelTypeNames("private class Helper\nclass Public", "android")).toEqual(["Public"]);
  });

  it("ignores the word class in comments, strings and character literals, and braces inside them", () => {
    const source = `
// this class handles things
/* a class Comment /* nested class Inner */ still comment */
class Real {
    val brace = "{ class InString"
    val ch = '{'
    val quote = '"'
    val raw = """
        class InRawString {
    """
}
class AfterReal
`;
    expect(extractTopLevelTypeNames(source, "android")).toEqual(["Real", "AfterReal"]);
  });
});

describe("extractTopLevelTypeNames (Swift)", () => {
  it("finds classes, structs, enums, protocols, actors and typealiases at the top level", () => {
    const source = `
import Foundation

@objc final class CameraPlugin: WefterPlugin {
    struct Nested {}
}
public struct CameraResult {}
enum CameraMode { case front }
protocol CameraDelegate: AnyObject {}
actor CameraQueue {}
typealias CameraMap = [String: Any]
extension WefterPlugin { func helper() {} }
fileprivate struct Hidden {}
private class AlsoHidden {}
`;
    expect(extractTopLevelTypeNames(source, "ios")).toEqual([
      "CameraPlugin",
      "CameraResult",
      "CameraMode",
      "CameraDelegate",
      "CameraQueue",
      "CameraMap",
    ]);
  });
});

describe("findNativeSourceCollisions", () => {
  it("finds nothing when plugins use distinct files and types", () => {
    const a = plugin("camera", { "android/CameraPlugin.kt": "class CameraPlugin" });
    const b = plugin("maps", { "android/MapsPlugin.kt": "class MapsPlugin" });
    expect(findNativeSourceCollisions([a, b], "android")).toEqual([]);
  });

  it("reports two plugins shipping the same file path, at any depth", () => {
    const a = plugin("camera", { "android/util/Helpers.kt": "class CameraHelpers" });
    const b = plugin("maps", { "android/util/Helpers.kt": "class MapsHelpers" });
    const [issue] = findNativeSourceCollisions([a, b], "android");
    expect(issue).toContain('Plugins "camera" and "maps" both ship android/util/Helpers.kt');
    expect(issue).toContain("overwrite");
  });

  it("reports two plugins declaring the same top-level type in different files", () => {
    const a = plugin("camera", { "ios/CameraPlugin.swift": "final class CameraPlugin {}\nstruct Utils {}" });
    const b = plugin("maps", { "ios/MapsUtils.swift": "struct Utils {}" });
    const issues = findNativeSourceCollisions([a, b], "ios");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('Plugins "camera" and "maps" both declare a top-level type "Utils" in ios/');
    expect(issues[0]).toContain("Swift module");
  });

  it("names every plugin in a three-way clash once", () => {
    const plugins = ["a", "b", "c"].map((n) => plugin(n, { [`android/${n}.kt`]: "object Shared" }));
    expect(findNativeSourceCollisions(plugins, "android")).toEqual([
      expect.stringContaining('Plugins "a", "b" and "c" both declare a top-level type "Shared"'),
    ]);
  });

  it("doesn't report private or nested types with the same name", () => {
    const a = plugin("camera", { "android/A.kt": "private class Helper\nclass CameraPlugin { class Inner }" });
    const b = plugin("maps", { "android/B.kt": "private class Helper\nclass MapsPlugin { class Inner }" });
    expect(findNativeSourceCollisions([a, b], "android")).toEqual([]);
  });
});

describe("unprefixedTypeNames", () => {
  it("lists top-level types that don't start with the plugin's prefix", () => {
    const p = plugin("secure-storage", {
      "android/SecureStoragePlugin.kt": "class SecureStoragePlugin\nobject SecureStorageKeys\nclass Utils",
    });
    expect(unprefixedTypeNames(p, "android")).toEqual(["Utils"]);
  });
});
