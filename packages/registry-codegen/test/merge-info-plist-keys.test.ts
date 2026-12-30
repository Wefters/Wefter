import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mergeIosInfoPlistKeys, writeIosInfoPlistKeys } from "../src/merge-info-plist-keys.js";
import { parsePlist } from "../src/plist.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

function plugin(name: string, infoPlist: Record<string, unknown>): DiscoveredPlugin {
  return {
    packageDir: `/fake/${name}`,
    manifest: PluginManifestSchema.parse({ name, manifestVersion: 3, ios: { infoPlist } }),
  };
}

describe("ios.infoPlist schema", () => {
  it("accepts strings, numbers, booleans, lists and dictionaries", () => {
    const parsed = PluginManifestSchema.parse({
      name: "push",
      ios: {
        infoPlist: {
          UIBackgroundModes: ["remote-notification"],
          FirebaseAppDelegateProxyEnabled: false,
          GADApplicationIdentifier: "ca-app-pub-1",
          SomeTimeout: 2.5,
          SDKSettings: { Region: "eu", Flags: [1, 2] },
        },
      },
    });
    expect(parsed.ios.infoPlist.SDKSettings).toEqual({ Region: "eu", Flags: [1, 2] });
  });

  it.each([
    ["CFBundleIdentifier", "written by the Wefter shell"],
    ["CFBundleURLTypes", "written by the Wefter shell"],
    ["UISupportedInterfaceOrientations~ipad", "written by the Wefter shell"],
    ["UIStatusBarHidden", "written by the Wefter shell"],
    ["NSAppTransportSecurity", "written by the Wefter shell"],
    ["NSCameraUsageDescription", "is a usage description"],
  ])("rejects the reserved key %s", (key, reason) => {
    const result = PluginManifestSchema.safeParse({ name: "x", ios: { infoPlist: { [key]: "v" } } });
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain(reason);
  });

  it("rejects values nested more than three levels deep", () => {
    const result = PluginManifestSchema.safeParse({ name: "x", ios: { infoPlist: { K: [[[["too deep"]]]] } } });
    expect(result.success).toBe(false);
  });
});

describe("mergeIosInfoPlistKeys", () => {
  it("is empty with no plugins", () => {
    expect(mergeIosInfoPlistKeys([])).toEqual({});
  });

  it("joins lists from several plugins without repeats, sorted by key", () => {
    expect(
      mergeIosInfoPlistKeys([
        plugin("push", { UIBackgroundModes: ["remote-notification", "fetch"] }),
        plugin("sync", { UIBackgroundModes: ["fetch", "processing"], LSApplicationQueriesSchemes: ["wallet"] }),
      ]),
    ).toEqual({
      LSApplicationQueriesSchemes: ["wallet"],
      UIBackgroundModes: ["remote-notification", "fetch", "processing"],
    });
  });

  it("merges dictionaries key by key", () => {
    expect(
      mergeIosInfoPlistKeys([
        plugin("a", { SDK: { One: true, List: ["x"] } }),
        plugin("b", { SDK: { Two: 2, List: ["y"] } }),
      ]),
    ).toEqual({ SDK: { One: true, List: ["x", "y"], Two: 2 } });
  });

  it("allows the same scalar twice", () => {
    expect(mergeIosInfoPlistKeys([plugin("a", { Flag: false }), plugin("b", { Flag: false })])).toEqual({
      Flag: false,
    });
  });

  it("fails on different scalars or types, naming the key and plugins", () => {
    expect(() => mergeIosInfoPlistKeys([plugin("a", { Flag: false }), plugin("b", { Flag: true })])).toThrow(
      /iOS Info.plist keys conflict:[\s\S]*"Flag": plugin "b" sets true, but "a" already set false/,
    );
    expect(() => mergeIosInfoPlistKeys([plugin("a", { Modes: ["x"] }), plugin("b", { Modes: "x" })])).toThrow(
      /"Modes"/,
    );
  });

  it("lets the app replace a value, settle a conflict, or remove a key with null", () => {
    const plugins = [plugin("a", { Flag: false, Modes: ["fetch"] }), plugin("b", { Other: "x" })];
    expect(mergeIosInfoPlistKeys(plugins, { Flag: true, Other: null, Extra: 1 })).toEqual({
      Extra: 1,
      Flag: true,
      Modes: ["fetch"],
    });
  });
});

describe("writeIosInfoPlistKeys", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>App</string>
${body}
</dict>
</plist>
`;

  function write(content: string): string {
    dir = mkdtempSync(join(tmpdir(), "wefter-infoplist-"));
    const path = join(dir, "Info.plist");
    writeFileSync(path, content);
    return path;
  }

  it("writes between the markers and replaces them on the next run", () => {
    const path = write(plist("\t<!-- WEFTER-INFOPLIST-START -->\n\t<!-- WEFTER-INFOPLIST-END -->"));
    writeIosInfoPlistKeys(path, { UIBackgroundModes: ["remote-notification"], Flag: false });
    expect(readFileSync(path, "utf-8")).toContain(
      "\t<!-- WEFTER-INFOPLIST-START -->\n\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>remote-notification</string>\n\t</array>\n\t<key>Flag</key>\n\t<false/>\n\t<!-- WEFTER-INFOPLIST-END -->",
    );
    expect(parsePlist(readFileSync(path, "utf-8"))).toEqual({
      CFBundleName: "App",
      UIBackgroundModes: ["remote-notification"],
      Flag: false,
    });

    writeIosInfoPlistKeys(path, {});
    expect(parsePlist(readFileSync(path, "utf-8"))).toEqual({ CFBundleName: "App" });
    expect(readFileSync(path, "utf-8")).toContain("<!-- WEFTER-INFOPLIST-START -->\n\t<!-- WEFTER-INFOPLIST-END -->");
  });

  it("adds the markers before the permissions block in older projects", () => {
    const path = write(plist("\t<!-- WEFTER-PERMISSIONS-START -->\n\t<!-- WEFTER-PERMISSIONS-END -->"));
    writeIosInfoPlistKeys(path, { Flag: true });
    const content = readFileSync(path, "utf-8");
    expect(content.indexOf("WEFTER-INFOPLIST-END")).toBeLessThan(content.indexOf("WEFTER-PERMISSIONS-START"));
    expect(parsePlist(content).Flag).toBe(true);
  });

  it("fails when Info.plist already sets the key outside the markers", () => {
    const path = write(
      plist(
        "\t<key>UIBackgroundModes</key>\n\t<array/>\n\t<!-- WEFTER-INFOPLIST-START -->\n\t<!-- WEFTER-INFOPLIST-END -->",
      ),
    );
    expect(() => writeIosInfoPlistKeys(path, { UIBackgroundModes: ["fetch"] })).toThrow(
      /Info.plist already sets "UIBackgroundModes"/,
    );
  });
});
