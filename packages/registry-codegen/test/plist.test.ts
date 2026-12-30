import { describe, expect, it } from "vitest";
import { parsePlist, renderPlistDocument, renderPlistValue } from "../src/plist.js";

describe("renderPlistValue", () => {
  it("renders each value type", () => {
    expect(renderPlistValue("a & b", 1)).toEqual(["\t<string>a &amp; b</string>"]);
    expect(renderPlistValue(true, 0)).toEqual(["<true/>"]);
    expect(renderPlistValue(false, 0)).toEqual(["<false/>"]);
    expect(renderPlistValue(42, 0)).toEqual(["<integer>42</integer>"]);
    expect(renderPlistValue(1.5, 0)).toEqual(["<real>1.5</real>"]);
    expect(renderPlistValue([], 0)).toEqual(["<array/>"]);
    expect(renderPlistValue({}, 0)).toEqual(["<dict/>"]);
    expect(renderPlistValue({ modes: ["fetch"] }, 1)).toEqual([
      "\t<dict>",
      "\t\t<key>modes</key>",
      "\t\t<array>",
      "\t\t\t<string>fetch</string>",
      "\t\t</array>",
      "\t</dict>",
    ]);
  });
});

describe("parsePlist", () => {
  it("reads back what renderPlistDocument writes", () => {
    const dict = {
      text: "<b> & 'quotes'",
      yes: true,
      no: false,
      count: 3,
      ratio: 0.25,
      list: ["a", 1, { nested: [] }],
      empty: {},
    };
    expect(parsePlist(renderPlistDocument(dict, "<!-- header -->"))).toEqual(dict);
  });

  it("ignores comments and reads self-closing strings, arrays and dictionaries", () => {
    const xml = `<?xml version="1.0"?>
<!-- a comment -->
<plist version="1.0">
<dict>
  <!-- inside -->
  <key>A</key><string/>
  <key>B</key><array/>
  <key>C</key><dict/>
  <key>D</key><data>AAEC</data>
</dict>
</plist>`;
    expect(parsePlist(xml)).toEqual({ A: "", B: [], C: {}, D: "AAEC" });
  });

  it("rejects documents it can't read", () => {
    expect(() => parsePlist("<plist><array/></plist>")).toThrow(/root value is not a <dict>/);
    expect(() => parsePlist("<dict></dict>")).toThrow(/root element is not <plist>/);
    expect(() => parsePlist("<plist><dict><key>A</key><bogus/></dict></plist>")).toThrow(/unknown element <bogus>/);
    expect(() => parsePlist("<plist><dict><key>A</key>")).toThrow(/ends early/);
  });
});
