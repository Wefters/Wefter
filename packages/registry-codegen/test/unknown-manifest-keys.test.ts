import { describe, expect, it } from "vitest";
import { findUnknownManifestKeys } from "../src/unknown-manifest-keys.js";

describe("findUnknownManifestKeys", () => {
  it("finds nothing in a manifest using only known keys", () => {
    expect(
      findUnknownManifestKeys({
        name: "camera",
        manifestVersion: 1,
        wefter: "^1.0.0",
        platforms: ["android", "ios"],
        permissions: { android: ["android.permission.CAMERA"], ios: { NSCameraUsageDescription: "Scan codes" } },
        nativeDependencies: { android: { gradle: ["a:b:1"], gradlePlugins: [{ id: "x", version: "1" }] } },
        android: { manifestEntries: [{ type: "activity", name: ".A", intentFilters: [{ action: "VIEW" }] }] },
        methods: ["scan"],
      }),
    ).toEqual([]);
  });

  it("doesn't treat a record's own keys (usage description names) as unknown", () => {
    expect(findUnknownManifestKeys({ name: "x", permissions: { ios: { AnythingGoesHere: "text" } } })).toEqual([]);
  });

  it("finds an unknown top-level key and suggests the likely intended one", () => {
    expect(findUnknownManifestKeys({ name: "x", permisions: {} })).toEqual([
      { path: "permisions", suggestion: "permissions" },
    ]);
  });

  it("finds unknown nested keys with their full path, including inside arrays", () => {
    expect(
      findUnknownManifestKeys({
        name: "x",
        nativeDependencies: { android: { gradel: [] } },
        android: { manifestEntries: [{ type: "activity", name: ".A", lauchMode: "singleTop" }] },
      }),
    ).toEqual([
      { path: "nativeDependencies.android.gradel", suggestion: "gradle" },
      { path: "android.manifestEntries[0].lauchMode", suggestion: "launchMode" },
    ]);
  });

  it("gives no suggestion when nothing known is close", () => {
    expect(findUnknownManifestKeys({ name: "x", somethingElseEntirely: true })).toEqual([
      { path: "somethingElseEntirely", suggestion: undefined },
    ]);
  });

  it("leaves values of the wrong type to the schema", () => {
    expect(findUnknownManifestKeys({ name: "x", permissions: "camera", methods: { a: 1 } })).toEqual([]);
  });

  it("finds typos inside manifest entry metaData and the ios object", () => {
    expect(
      findUnknownManifestKeys({
        name: "x",
        ios: { entitlments: {} },
        android: {
          manifestEntries: [{ type: "provider", name: ".P", authorities: "a", metaData: [{ name: "k", vaule: "v" }] }],
        },
      }),
    ).toEqual([
      { path: "ios.entitlments", suggestion: "entitlements" },
      { path: "android.manifestEntries[0].metaData[0].vaule", suggestion: "value" },
    ]);
  });
});
