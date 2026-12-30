import { describe, expect, it } from "vitest";
import { mergeIosEntitlements, needsAppleApproval } from "../src/merge-entitlements.js";
import { PluginManifestSchema } from "../src/schema/plugin-schema.js";
import type { DiscoveredPlugin } from "../src/scan-plugins.js";

function plugin(name: string, entitlements: Record<string, unknown>): DiscoveredPlugin {
  return {
    packageDir: `/fake/${name}`,
    manifest: PluginManifestSchema.parse({ name, manifestVersion: 2, ios: { entitlements } }),
  };
}

const domains = { "com.apple.developer.associated-domains": ["applinks:shop.example.com"] };

describe("mergeIosEntitlements", () => {
  it("is empty with no plugins and no app settings", () => {
    expect(mergeIosEntitlements([])).toEqual({});
  });

  it("adds every plugin's entitlements to the app's own, sorted by key", () => {
    expect(
      mergeIosEntitlements(
        [
          plugin("push", { "aps-environment": "development" }),
          plugin("apple-sign-in", { "com.apple.developer.applesignin": ["Default"] }),
        ],
        domains,
      ),
    ).toEqual({
      "aps-environment": "development",
      "com.apple.developer.applesignin": ["Default"],
      "com.apple.developer.associated-domains": ["applinks:shop.example.com"],
    });
  });

  it("joins lists from several sources without duplicates", () => {
    const merged = mergeIosEntitlements(
      [
        plugin("a", { "com.apple.security.application-groups": ["group.one", "group.two"] }),
        plugin("b", { "com.apple.security.application-groups": ["group.two", "group.three"] }),
      ],
      {},
    );
    expect(merged["com.apple.security.application-groups"]).toEqual(["group.one", "group.two", "group.three"]);
  });

  it("joins a plugin's associated domains with the app's Universal Links domains", () => {
    const merged = mergeIosEntitlements(
      [plugin("auth", { "com.apple.developer.associated-domains": ["webcredentials:auth.example.com"] })],
      domains,
    );
    expect(merged["com.apple.developer.associated-domains"]).toEqual([
      "applinks:shop.example.com",
      "webcredentials:auth.example.com",
    ]);
  });

  it("accepts two plugins asking for the same value", () => {
    expect(
      mergeIosEntitlements([
        plugin("a", { "aps-environment": "development" }),
        plugin("b", { "aps-environment": "development" }),
      ]),
    ).toEqual({ "aps-environment": "development" });
  });

  it("fails when two plugins set different values, naming both", () => {
    expect(() =>
      mergeIosEntitlements([
        plugin("push", { "aps-environment": "development" }),
        plugin("other", { "aps-environment": "production" }),
      ]),
    ).toThrow(/"aps-environment": plugin "push" sets "development", but plugin "other" sets "production"/);
  });

  it("fails when one source gives a list and another a single value", () => {
    expect(() =>
      mergeIosEntitlements([plugin("a", { "com.example.key": ["x"] }), plugin("b", { "com.example.key": "x" })]),
    ).toThrow(/iOS entitlements conflict/);
  });

  it("lets the app's overrides win, and settle a conflict between plugins", () => {
    const plugins = [
      plugin("push", { "aps-environment": "development" }),
      plugin("other", { "aps-environment": "production" }),
    ];
    expect(() => mergeIosEntitlements(plugins)).toThrow();

    expect(mergeIosEntitlements([plugins[0]], {}, { "aps-environment": "production" })).toEqual({
      "aps-environment": "production",
    });
  });

  it("removes a key the app sets to null", () => {
    expect(
      mergeIosEntitlements([plugin("push", { "aps-environment": "development" })], domains, {
        "aps-environment": null,
      }),
    ).toEqual(domains);
  });
});

describe("needsAppleApproval", () => {
  it("matches the listed keys and the carplay wildcard", () => {
    expect(needsAppleApproval("com.apple.developer.healthkit")).toBe(true);
    expect(needsAppleApproval("com.apple.developer.carplay-audio")).toBe(true);
    expect(needsAppleApproval("aps-environment")).toBe(false);
  });
});
