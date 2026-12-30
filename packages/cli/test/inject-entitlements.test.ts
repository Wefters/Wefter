import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { mergeIosEntitlements, PluginManifestSchema, type DiscoveredPlugin } from "@wefterjs/registry-codegen";
import { iosEntitlementsPath } from "../src/native/inject-deep-links.js";
import {
  deepLinkEntitlements,
  injectEntitlementsIos,
  renderIosEntitlements,
  withPushEnvironment,
} from "../src/native/inject-entitlements.js";

const iosTemplateDir = join(dirname(fileURLToPath(import.meta.url)), "../../../shells/ios-template");

const push: DiscoveredPlugin = {
  packageDir: "/fake/push",
  manifest: PluginManifestSchema.parse({
    name: "push",
    manifestVersion: 2,
    ios: { entitlements: { "aps-environment": "development" } },
  }),
};

let tmpDir: string;
let plistPath: string;
let configDir: string;
let appDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "wefter-entitlements-"));
  cpSync(join(iosTemplateDir, "Config"), join(tmpDir, "Config"), { recursive: true });
  appDir = join(tmpDir, "WefterBridge");
  mkdirSync(appDir);
  cpSync(join(iosTemplateDir, "WefterBridge/Info.plist"), join(appDir, "Info.plist"));
  plistPath = join(appDir, "Info.plist");
  configDir = join(tmpDir, "Config");
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

const xcconfig = (env: string) => readFileSync(join(configDir, `Environment-${env}.xcconfig`), "utf-8");
const entitlementsFile = (env: string) => readFileSync(iosEntitlementsPath(appDir, env), "utf-8");

describe("withPushEnvironment", () => {
  it("lets the build choose Apple's push service, development unless told otherwise", () => {
    const entitlements = withPushEnvironment(mergeIosEntitlements([push]), {});
    expect(entitlements).toEqual({ "aps-environment": "$(WEFTER_PUSH_ENVIRONMENT)" });

    injectEntitlementsIos(plistPath, configDir, { development: entitlements });
    expect(entitlementsFile("development")).toContain("<string>$(WEFTER_PUSH_ENVIRONMENT)</string>");
    expect(xcconfig("development")).toContain("WEFTER_PUSH_ENVIRONMENT = development");
    expect(xcconfig("production")).not.toContain("WEFTER_PUSH_ENVIRONMENT");
  });

  it("keeps the app's own value and apps without push as they are", () => {
    const own = { "aps-environment": "production" };
    expect(withPushEnvironment(own, own)).toEqual(own);
    expect(withPushEnvironment({}, {})).toEqual({});
  });
});

describe("renderIosEntitlements", () => {
  it("renders strings, booleans and lists, escaping XML", () => {
    expect(
      renderIosEntitlements({
        "aps-environment": "development",
        "com.apple.developer.applesignin": ["Default"],
        "com.example.flag": true,
        "com.example.text": "a & <b>",
      }),
    ).toContain(
      [
        "\t<key>aps-environment</key>",
        "\t<string>development</string>",
        "\t<key>com.apple.developer.applesignin</key>",
        "\t<array>",
        "\t\t<string>Default</string>",
        "\t</array>",
        "\t<key>com.example.flag</key>",
        "\t<true/>",
        "\t<key>com.example.text</key>",
        "\t<string>a &amp; &lt;b&gt;</string>",
      ].join("\n"),
    );
  });

  it("is null with no entitlements", () => {
    expect(renderIosEntitlements({})).toBeNull();
  });
});

describe("deepLinkEntitlements", () => {
  it("turns verified domains into the associated-domains entitlement", () => {
    expect(deepLinkEntitlements(["shop.example.com"])).toEqual({
      "com.apple.developer.associated-domains": ["applinks:shop.example.com"],
    });
    expect(deepLinkEntitlements([])).toEqual({});
  });
});

describe("injectEntitlementsIos", () => {
  it("gives an environment with only plugin entitlements a file and CODE_SIGN_ENTITLEMENTS", () => {
    injectEntitlementsIos(plistPath, configDir, { development: mergeIosEntitlements([push]) });

    expect(entitlementsFile("development")).toContain("<key>aps-environment</key>");
    expect(xcconfig("development")).toContain(
      "// WEFTER-ENTITLEMENTS-START\nCODE_SIGN_ENTITLEMENTS = WefterBridge/Entitlements-development.entitlements\n" +
        "// WEFTER-ENTITLEMENTS-END",
    );
    expect(xcconfig("production")).not.toContain("CODE_SIGN_ENTITLEMENTS");
    expect(existsSync(iosEntitlementsPath(appDir, "production"))).toBe(false);
  });

  it("writes Universal Links domains and plugin entitlements into one file", () => {
    const merged = mergeIosEntitlements([push], deepLinkEntitlements(["shop.example.com"]));
    injectEntitlementsIos(plistPath, configDir, { production: merged });

    const file = entitlementsFile("production");
    expect(file).toContain("<key>aps-environment</key>");
    expect(file).toContain("<string>applinks:shop.example.com</string>");
    expect(file.indexOf("aps-environment")).toBeLessThan(file.indexOf("associated-domains"));
  });

  it("removes the file and setting when the entitlements go away, back to the template", () => {
    injectEntitlementsIos(plistPath, configDir, { production: mergeIosEntitlements([push]) });
    injectEntitlementsIos(plistPath, configDir, { production: mergeIosEntitlements([]) });

    expect(existsSync(iosEntitlementsPath(appDir, "production"))).toBe(false);
    expect(xcconfig("production")).toBe(
      readFileSync(join(iosTemplateDir, "Config/Environment-production.xcconfig"), "utf-8"),
    );
  });

  it("gives the same files when run twice", () => {
    const byEnv = { development: mergeIosEntitlements([push]), production: mergeIosEntitlements([push]) };
    injectEntitlementsIos(plistPath, configDir, byEnv);
    const once = [xcconfig("development"), xcconfig("production"), entitlementsFile("production")];
    injectEntitlementsIos(plistPath, configDir, byEnv);
    expect([xcconfig("development"), xcconfig("production"), entitlementsFile("production")]).toEqual(once);
  });

  it("adds the markers to an xcconfig that predates them", () => {
    writeFileSync(join(configDir, "Environment-production.xcconfig"), "PRODUCT_NAME = X\n");

    injectEntitlementsIos(plistPath, configDir, { production: mergeIosEntitlements([push]) });

    expect(xcconfig("production")).toBe(
      "PRODUCT_NAME = X\n// WEFTER-ENTITLEMENTS-START\n" +
        "CODE_SIGN_ENTITLEMENTS = WefterBridge/Entitlements-production.entitlements\n// WEFTER-ENTITLEMENTS-END\n",
    );
  });

  it("replaces an entitlements file an older sync generated for Universal Links", () => {
    writeFileSync(
      iosEntitlementsPath(appDir, "production"),
      "<!-- Generated by `wefter sync` from deepLinks in wefter.config.json. Changes here are overwritten. -->\n",
    );

    injectEntitlementsIos(plistPath, configDir, { production: mergeIosEntitlements([push]) });

    expect(entitlementsFile("production")).toContain("aps-environment");
  });

  it("refuses to overwrite a hand-written entitlements file", () => {
    writeFileSync(iosEntitlementsPath(appDir, "production"), "<plist><dict/></plist>\n");

    expect(() => injectEntitlementsIos(plistPath, configDir, { production: mergeIosEntitlements([push]) })).toThrow(
      /was not written by wefter sync/,
    );
  });
});
