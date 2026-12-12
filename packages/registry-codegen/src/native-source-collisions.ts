/**
 * Finds plugins whose native source would clash once woven into the app. Sync copies every plugin's
 * `android/` folder into one Kotlin package and every `ios/` folder into one Swift module, so two plugins
 * shipping the same file path would overwrite each other, and two plugins declaring the same top-level type
 * would stop the app from compiling.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { classNameFor } from "./codegen-android.js";
import type { DiscoveredPlugin } from "./scan-plugins.js";
import type { Platform } from "./schema/plugin-schema.js";

/** The source file extension of each platform. */
const SOURCE_EXTENSION: Record<Platform, string> = { android: ".kt", ios: ".swift" };

/**
 * A top-level type declaration, with its modifiers in group 1 and its name in group 2. Annotations
 * (`@objc`, `@Suppress("x")`) may come first.
 */
const DECLARATION_PATTERN: Record<Platform, RegExp> = {
  android:
    /^\s*(?:@[\w.]+(?:\([^)]*\))?\s+)*((?:(?:public|internal|private|protected|open|abstract|sealed|data|enum|annotation|inner|value|final|expect|actual|fun)\s+)*)(?:class|object|interface|typealias)\s+([A-Za-z_]\w*)/,
  ios: /^\s*(?:@\w+(?:\([^)]*\))?\s+)*((?:(?:public|internal|private|fileprivate|open|final|indirect)\s+)*)(?:class|struct|enum|protocol|actor|typealias)\s+([A-Za-z_]\w*)/,
};

/** Modifiers that keep a top-level type inside its own file, so it can't clash with another file's. */
const FILE_PRIVATE_MODIFIERS = /\b(?:private|fileprivate)\b/;

/**
 * The index of the quote closing a Kotlin character literal (`'{'`, `'"'`, `'\n'`, `'A'`) that opens at
 * `start`, or -1 when the quote at `start` doesn't open one.
 */
function charLiteralEnd(source: string, start: number): number {
  // Kotlin char literals: '{' is a brace that is NOT a fucking brace. Seven chars max, because '\uFFFF'
  // is the longest bullshit Kotlin lets you put between single quotes.
  const end = source.indexOf("'", start + (source[start + 1] === "\\" ? 3 : 2));
  if (end === -1 || end - start > 7 || source.slice(start, end).includes("\n")) return -1;
  return end;
}

/**
 * Removes comments and the contents of string and character literals, keeping line breaks, so braces and
 * words inside them are not mistaken for code. Handles nested block comments and `"""` strings, which both
 * Kotlin and Swift have.
 */
function stripCommentsAndStrings(source: string): string {
  // Welcome to hell. A hand-rolled lexer for two languages, nested /* comments */ and """ strings.
  // It is not a fucking regex, it is a state machine. It is not a fucking parser, it is a lexer. It is not a fucking lexer, it is a state machine. It is not a fucking state machine, it is a hand-rolled lexer for two languages, nested /* comments */ and """ strings. Every fucking time you see it you get confused even if you wrote it.
  // It works. Don't touch it. Seriously, don't fucking touch it without running the tests.
  let out = "";
  let i = 0;
  while (i < source.length) {
    const two = source.slice(i, i + 2);
    if (two === "//") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (two === "/*") {
      let depth = 0;
      while (i < source.length) {
        if (source.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (source.startsWith("*/", i)) {
          depth--;
          i += 2;
          if (depth === 0) break;
        } else {
          if (source[i] === "\n") out += "\n";
          i++;
        }
      }
    } else if (source.startsWith('"""', i)) {
      i += 3;
      while (i < source.length && !source.startsWith('"""', i)) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 3;
      out += '""';
    } else if (source[i] === '"') {
      i++;
      while (i < source.length && source[i] !== '"' && source[i] !== "\n") {
        i += source[i] === "\\" ? 2 : 1;
      }
      i++;
      out += '""';
    } else if (source[i] === "'" && charLiteralEnd(source, i) !== -1) {
      i = charLiteralEnd(source, i) + 1;
      out += "''";
    } else {
      out += source[i];
      i++;
    }
  }
  return out;
}

/**
 * Names of the top-level types declared in one Kotlin or Swift file, leaving out `private` and
 * `fileprivate` ones. Nested types are left out too: they live inside their outer type's name.
 */
export function extractTopLevelTypeNames(source: string, platform: Platform): string[] {
  const names: string[] = [];
  let depth = 0;
  for (const line of stripCommentsAndStrings(source).split("\n")) {
    if (depth === 0) {
      const match = DECLARATION_PATTERN[platform].exec(line);
      if (match && !FILE_PRIVATE_MODIFIERS.test(match[1])) names.push(match[2]);
    }
    for (const char of line) {
      if (char === "{") depth++;
      else if (char === "}") depth = Math.max(0, depth - 1);
    }
  }
  return names;
}

/** Every file under `dir`, as paths relative to it with `/` separators. */
function listFiles(dir: string): string[] {
  const files: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) visit(path);
      else files.push(relative(dir, path).split(sep).join("/"));
    }
  };
  if (existsSync(dir)) visit(dir);
  return files;
}

/** The files of a plugin's platform folder and the top-level types each declares. */
interface PluginSource {
  name: string;
  files: string[];
  types: string[];
}

function readPluginSource(plugin: DiscoveredPlugin, platform: Platform): PluginSource {
  const dir = join(plugin.packageDir, platform);
  const files = listFiles(dir);
  const types = files
    .filter((f) => f.endsWith(SOURCE_EXTENSION[platform]))
    .flatMap((f) => extractTopLevelTypeNames(readFileSync(join(dir, f), "utf-8"), platform));
  return { name: plugin.manifest.name, files, types: [...new Set(types)] };
}

/** Groups plugin names by key and keeps the keys more than one plugin uses. */
function shared(entries: Array<[key: string, plugin: string]>): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const [key, plugin] of entries) {
    const list = byKey.get(key) ?? [];
    if (!list.includes(plugin)) list.push(plugin);
    byKey.set(key, list);
  }
  return new Map([...byKey].filter(([, plugins]) => plugins.length > 1));
}

function quoteList(names: string[]): string {
  const quoted = names.map((n) => `"${n}"`);
  return quoted.length <= 2
    ? quoted.join(" and ")
    : `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
}

/**
 * Lists clashes between the given plugins' `platform` folders: the same file path shipped by two plugins,
 * or the same top-level type declared by two plugins. Pass only the plugins whose source goes into the app
 * for that platform.
 */
export function findNativeSourceCollisions(plugins: DiscoveredPlugin[], platform: Platform): string[] {
  const sources = plugins.map((p) => readPluginSource(p, platform));
  const language = platform === "android" ? "Kotlin package" : "Swift module";
  const issues: string[] = [];

  for (const [file, names] of shared(sources.flatMap((s) => s.files.map((f): [string, string] => [f, s.name])))) {
    issues.push(
      `Plugins ${quoteList(names)} both ship ${platform}/${file}. Plugin native files are copied into one ` +
        `folder, so one would overwrite the other. Rename the file in one plugin, prefixed with its name.`,
    );
  }
  for (const [type, names] of shared(sources.flatMap((s) => s.types.map((t): [string, string] => [t, s.name])))) {
    issues.push(
      `Plugins ${quoteList(names)} both declare a top-level type "${type}" in ${platform}/. Every plugin's ` +
        `source is compiled into one ${language}, so the app won't build. Rename the type in one plugin, ` +
        `prefixed with its name, or make it private.`,
    );
  }
  return issues;
}

/**
 * The top-level types in a plugin's `platform` folder whose names don't start with the plugin's own prefix
 * (`SecureStorage` for `secure-storage`). Generic names such as `Utils` are the ones that clash with other
 * plugins.
 */
export function unprefixedTypeNames(plugin: DiscoveredPlugin, platform: Platform): string[] {
  const prefix = classNameFor(plugin.manifest.name).replace(/Plugin$/, "");
  return readPluginSource(plugin, platform).types.filter((t) => !t.startsWith(prefix));
}
