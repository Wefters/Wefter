/**
 * Just enough of Apple's XML property list format for Wefter: rendering `Info.plist` values that plugins
 * declare, and reading and writing plugins' privacy manifests (`PrivacyInfo.xcprivacy`). Supports strings,
 * numbers, booleans, arrays and dictionaries; `<data>` and `<date>` values are read as strings.
 */

import type { PlistValue } from "./schema/plugin-schema.js";

/** Escapes text for a plist element. */
export function escapePlistText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Reverses {@link escapePlistText}, and the other XML entities a hand-written plist may use. */
function unescapePlistText(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

/**
 * The lines of one plist value, each starting with `indent` tabs. Whole numbers are written as
 * `<integer>`, others as `<real>`.
 */
export function renderPlistValue(value: PlistValue, indent: number): string[] {
  const pad = "\t".repeat(indent);
  if (typeof value === "boolean") return [`${pad}<${value}/>`];
  if (typeof value === "number") {
    return [Number.isInteger(value) ? `${pad}<integer>${value}</integer>` : `${pad}<real>${value}</real>`];
  }
  if (typeof value === "string") return [`${pad}<string>${escapePlistText(value)}</string>`];
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${pad}<array/>`];
    return [`${pad}<array>`, ...value.flatMap((item) => renderPlistValue(item, indent + 1)), `${pad}</array>`];
  }
  const keys = Object.keys(value);
  if (keys.length === 0) return [`${pad}<dict/>`];
  return [
    `${pad}<dict>`,
    ...keys.flatMap((key) => [
      `${pad}\t<key>${escapePlistText(key)}</key>`,
      ...renderPlistValue(value[key], indent + 1),
    ]),
    `${pad}</dict>`,
  ];
}

/** A whole plist document whose root is `dict`. */
export function renderPlistDocument(dict: Record<string, PlistValue>, header?: string): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    ...(header ? [header] : []),
    `<plist version="1.0">`,
    ...renderPlistValue(dict, 0),
    `</plist>`,
    "",
  ].join("\n");
}

/** A tag in a plist document: its name, whether it closes or is empty (`<true/>`), and its text after it. */
interface Token {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  text: string;
}

/** Splits a plist document into tags, dropping the XML declaration, doctype and comments. */
function tokenize(xml: string): Token[] {
  // Parsing XML with a regex. Yes, THAT Stack Overflow answer. Yes, we read it. No, we don't give a shit:
  // plists are boring enough for this to work. Feed it anything fancy and it'll shit the bed.
  const body = xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/g, "");
  const tokens: Token[] = [];
  const pattern = /<(\/?)([A-Za-z]+)[^>]*?(\/?)>([^<]*)/g;
  for (const match of body.matchAll(pattern)) {
    tokens.push({ closing: match[1] === "/", name: match[2], selfClosing: match[3] === "/", text: match[4] });
  }
  return tokens;
}

/**
 * Parses an XML plist whose root is a dictionary, such as a privacy manifest.
 *
 * @throws {Error} When the document is not a plist this parser understands.
 */
export function parsePlist(xml: string): Record<string, PlistValue> {
  const tokens = tokenize(xml);
  let position = 0;

  const fail = (message: string): never => {
    throw new Error(`Not a valid plist: ${message}`);
  };
  const next = (): Token => tokens[position++] ?? fail("it ends early");
  const expectClose = (name: string) => {
    const token = next();
    if (!token.closing || token.name !== name)
      fail(`expected </${name}>, found <${token.closing ? "/" : ""}${token.name}>`);
  };

  const parseValue = (): PlistValue => {
    const token = next();
    if (token.closing) fail(`unexpected </${token.name}>`);
    switch (token.name) {
      case "true":
      case "false":
        if (!token.selfClosing) expectClose(token.name);
        return token.name === "true";
      case "string":
      case "data":
      case "date":
        if (token.selfClosing) return "";
        expectClose(token.name);
        return unescapePlistText(token.text);
      case "integer":
      case "real": {
        expectClose(token.name);
        const number = Number(token.text.trim());
        return Number.isNaN(number) ? fail(`"${token.text}" is not a number`) : number;
      }
      case "array": {
        const items: PlistValue[] = [];
        if (token.selfClosing) return items;
        while (!(tokens[position]?.closing && tokens[position].name === "array")) items.push(parseValue());
        expectClose("array");
        return items;
      }
      case "dict": {
        const dict: Record<string, PlistValue> = {};
        if (token.selfClosing) return dict;
        while (!(tokens[position]?.closing && tokens[position].name === "dict")) {
          const keyToken = next();
          if (keyToken.name !== "key" || keyToken.closing) fail(`expected <key>, found <${keyToken.name}>`);
          expectClose("key");
          dict[unescapePlistText(keyToken.text)] = parseValue();
        }
        expectClose("dict");
        return dict;
      }
      default:
        return fail(`unknown element <${token.name}>`);
    }
  };

  const root = next();
  if (root.name !== "plist" || root.closing) fail("the root element is not <plist>");
  const value = parseValue();
  if (typeof value !== "object" || Array.isArray(value)) fail("the root value is not a <dict>");
  expectClose("plist");
  return value as Record<string, PlistValue>;
}
