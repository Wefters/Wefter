import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  collectMavenRepositories,
  computeGradleMerge,
  mergeGradleDeps,
  mergeMavenRepositories,
} from "../src/merge-gradle-deps.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

function plugin(name: string, android: Record<string, unknown>): DiscoveredPlugin {
  return {
    packageDir: `/fake/${name}`,
    manifest: PluginManifestSchema.parse({ name, manifestVersion: 4, nativeDependencies: { android } }),
  };
}

const messaging = plugin("push", {
  gradle: [{ platform: "com.google.firebase:firebase-bom:35.1.0" }, "com.google.firebase:firebase-messaging"],
});
const analytics = plugin("analytics", {
  gradle: [{ platform: "com.google.firebase:firebase-bom:35.1.0" }, "com.google.firebase:firebase-analytics"],
});

describe("computeGradleMerge: platforms", () => {
  it("shares one platform between plugins and keeps versionless libraries", () => {
    expect(computeGradleMerge([messaging, analytics])).toEqual({
      platforms: ["com.google.firebase:firebase-bom:35.1.0"],
      deps: ["com.google.firebase:firebase-messaging", "com.google.firebase:firebase-analytics"],
      conflicts: [],
      errors: [],
    });
  });

  it("covers libraries in groups below the platform's group", () => {
    const compose = plugin("ui", {
      gradle: [{ platform: "androidx.compose:compose-bom:2026.01.00" }, "androidx.compose.ui:ui"],
    });
    expect(computeGradleMerge([compose]).errors).toEqual([]);
  });

  it("fails a versionless library no platform covers", () => {
    const loose = plugin("loose", { gradle: ["com.example:sdk"] });
    expect(computeGradleMerge([loose]).errors[0]).toMatch(
      /Plugin "loose" declares "com.example:sdk" without a version, but no plugin declares a Gradle platform \(BoM\) for "com.example"/,
    );
  });

  it("drops a versionless library when a plugin gives it an explicit version", () => {
    const pinned = plugin("pinned", { gradle: ["com.google.firebase:firebase-messaging:24.0.0"] });
    expect(computeGradleMerge([messaging, pinned]).deps).toEqual(["com.google.firebase:firebase-messaging:24.0.0"]);
  });

  it("fails two plugins using different versions of one platform, naming both", () => {
    const older = plugin("older", { gradle: [{ platform: "com.google.firebase:firebase-bom:34.0.0" }] });
    const { errors, platforms } = computeGradleMerge([messaging, older]);
    expect(platforms).toEqual([]);
    expect(errors[0]).toContain(
      'Gradle platform "com.google.firebase:firebase-bom" is used at different versions: plugin "push" uses 35.1.0, plugin "older" uses 34.0.0.',
    );
  });

  it("lets the app pin a platform version, which settles a conflict and always wins", () => {
    const older = plugin("older", { gradle: [{ platform: "com.google.firebase:firebase-bom:34.0.0" }] });
    const pins = { "com.google.firebase:firebase-bom": "36.0.0" };
    expect(computeGradleMerge([messaging, older], pins)).toMatchObject({
      platforms: ["com.google.firebase:firebase-bom:36.0.0"],
      errors: [],
    });
  });

  it("fails a platform that isn't group:artifact:version", () => {
    const bad = plugin("bad", { gradle: [{ platform: "com.example:bom" }] });
    expect(computeGradleMerge([bad]).errors[0]).toContain('declares the Gradle platform "com.example:bom"');
  });
});

describe("mergeGradleDeps with platforms and .aar files", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes platforms first, then libraries, then local .aar files", () => {
    dir = mkdtempSync(join(tmpdir(), "wefter-gradle-"));
    const path = join(dir, "build.gradle.kts");
    writeFileSync(path, "dependencies {\n    // WEFTER-PLUGIN-DEPS-START\n    // WEFTER-PLUGIN-DEPS-END\n}\n");

    const written = mergeGradleDeps([messaging], path, { aarPaths: ["libs/plugins/esewa/esewa-sdk.aar"] });

    expect(readFileSync(path, "utf-8")).toBe(
      "dependencies {\n" +
        "    // WEFTER-PLUGIN-DEPS-START\n" +
        '    implementation(platform("com.google.firebase:firebase-bom:35.1.0"))\n' +
        '    implementation("com.google.firebase:firebase-messaging")\n' +
        '    implementation(files("libs/plugins/esewa/esewa-sdk.aar"))\n' +
        "    // WEFTER-PLUGIN-DEPS-END\n" +
        "}\n",
    );
    expect(written).toEqual([
      "platform(com.google.firebase:firebase-bom:35.1.0)",
      "com.google.firebase:firebase-messaging",
      "files(libs/plugins/esewa/esewa-sdk.aar)",
    ]);
  });

  it("throws on merge errors without writing", () => {
    dir = mkdtempSync(join(tmpdir(), "wefter-gradle-"));
    const path = join(dir, "build.gradle.kts");
    writeFileSync(path, "dependencies {\n}\n");
    expect(() => mergeGradleDeps([plugin("loose", { gradle: ["com.example:sdk"] })], path)).toThrow(
      /Gradle dependencies can't be merged/,
    );
    expect(readFileSync(path, "utf-8")).toBe("dependencies {\n}\n");
  });
});

describe("Maven repositories", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const SETTINGS = `dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        // WEFTER-MAVEN-REPOSITORIES-START
        // WEFTER-MAVEN-REPOSITORIES-END
    }
}
`;

  it("rejects http:// repositories in plugin.json", () => {
    expect(
      PluginManifestSchema.safeParse({
        name: "x",
        nativeDependencies: { android: { repositories: [{ url: "http://repo.example.com" }] } },
      }).success,
    ).toBe(false);
  });

  it("lists each repository once, without Google and Maven Central", () => {
    const a = plugin("a", {
      repositories: [{ url: "https://jitpack.io/" }, { url: "https://repo.maven.apache.org/maven2" }],
    });
    const b = plugin("b", {
      repositories: [{ url: "https://jitpack.io" }, { url: "https://maven.vendor.example/releases" }],
    });
    expect(collectMavenRepositories([a, b])).toEqual([
      { url: "https://jitpack.io", pluginNames: ["a", "b"] },
      { url: "https://maven.vendor.example/releases", pluginNames: ["b"] },
    ]);
  });

  it("writes maven blocks, with credentials from environment variables the app names", () => {
    dir = mkdtempSync(join(tmpdir(), "wefter-settings-"));
    const path = join(dir, "settings.gradle.kts");
    writeFileSync(path, SETTINGS);
    const vendor = plugin("vendor", {
      repositories: [{ url: "https://jitpack.io" }, { url: "https://maven.vendor.example/releases" }],
    });

    mergeMavenRepositories([vendor], path, {
      "https://maven.vendor.example/releases/": { usernameEnv: "VENDOR_USER", passwordEnv: "VENDOR_TOKEN" },
    });

    expect(readFileSync(path, "utf-8")).toBe(`dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        // WEFTER-MAVEN-REPOSITORIES-START
        maven {
            url = uri("https://jitpack.io")
        }
        maven {
            url = uri("https://maven.vendor.example/releases")
            credentials {
                username = System.getenv("VENDOR_USER")
                password = System.getenv("VENDOR_TOKEN")
            }
        }
        // WEFTER-MAVEN-REPOSITORIES-END
    }
}
`);
    mergeMavenRepositories([], path);
    expect(readFileSync(path, "utf-8")).toBe(SETTINGS);
  });

  it("adds the markers to settings made before they existed", () => {
    dir = mkdtempSync(join(tmpdir(), "wefter-settings-"));
    const path = join(dir, "settings.gradle.kts");
    writeFileSync(
      path,
      "pluginManagement {\n    repositories {\n        google()\n    }\n}\n\ndependencyResolutionManagement {\n    repositories {\n        google()\n        mavenCentral()\n    }\n}\n",
    );
    mergeMavenRepositories([plugin("a", { repositories: [{ url: "https://jitpack.io" }] })], path);
    const content = readFileSync(path, "utf-8");
    expect(content).toContain(
      '        mavenCentral()\n        // WEFTER-MAVEN-REPOSITORIES-START\n        maven {\n            url = uri("https://jitpack.io")\n        }\n        // WEFTER-MAVEN-REPOSITORIES-END\n    }\n}',
    );
    expect(content.indexOf("WEFTER-MAVEN")).toBeGreaterThan(content.indexOf("dependencyResolutionManagement"));
  });
});
