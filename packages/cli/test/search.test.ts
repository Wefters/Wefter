import { afterEach, describe, expect, it, vi } from "vitest";
import { search } from "../src/commands/search.js";

afterEach(() => vi.restoreAllMocks());

/** Mocks `fetch` with an npm search response for `names`, recording the URL asked for. */
function mockRegistry(names: string[]): string[] {
  const urls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    urls.push(String(input));
    return new Response(
      JSON.stringify({
        objects: names.map((name) => ({
          package: { name, version: "1.0.0", description: `${name} plugin`, links: { npm: `https://npm/${name}` } },
        })),
      }),
      { status: 200 },
    );
  });
  return urls;
}

describe("search", () => {
  it("searches npm by the wefter-plugin keyword and lists official plugins first", async () => {
    const urls = mockRegistry(["acme-payments", "@wefterjs/share", "esewa-pay"]);

    const results = await search("pay");

    expect(decodeURIComponent(urls[0])).toContain("/-/v1/search?text=keywords:wefter-plugin pay&size=20");
    expect(results.map((r) => [r.name, r.official])).toEqual([
      ["@wefterjs/share", true],
      ["acme-payments", false],
      ["esewa-pay", false],
    ]);
    expect(results[1]).toMatchObject({ version: "1.0.0", description: "acme-payments plugin" });
  });

  it("fails with the registry's status", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 503 }));
    await expect(search("x")).rejects.toThrow("npm registry returned HTTP 503 for the search.");
  });
});
