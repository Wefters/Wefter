/**
 * Finds `plugin.json` keys the schema doesn't know. Zod drops unknown keys without a word, so a typo such
 * as `"entitlments"`, or a field from a newer Wefter, would otherwise be ignored silently.
 */

import type { z } from "zod";
import { PluginManifestSchema } from "./schema/plugin-schema.js";

/** A key the schema doesn't know, as a dotted path (`android.manifestEntries[0].lauchMode`). */
export interface UnknownManifestKey {
  path: string;
  /** A known key at the same place with a similar spelling, if there is one. */
  suggestion?: string;
}

/** The parts of Zod's internal schema definition this walk reads. */
interface SchemaDef {
  type: string;
  innerType?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  valueType?: z.ZodType;
}

function defOf(schema: z.ZodType): SchemaDef {
  // Rummaging through Zod's private _zod guts like a raccoon in a bin. The next Zod major will break
  // this, and honestly we'll deserve it.
  return (schema as unknown as { _zod: { def: SchemaDef } })._zod.def;
}

/** Removes `.default()`, `.optional()` and `.nullable()` wrappers. */
function unwrap(schema: z.ZodType): z.ZodType {
  // Peel the onion: default, optional, nullable, repeat until something real falls out or we start crying.
  let current = schema;
  for (;;) {
    const def = defOf(current);
    if ((def.type === "default" || def.type === "optional" || def.type === "nullable") && def.innerType) {
      current = def.innerType;
    } else {
      return current;
    }
  }
}

/** The edit distance between two strings, for spelling suggestions. */
function editDistance(a: string, b: string): number {
  // Levenshtein with a single row, because two rows is apparently for peasants. Don't ask what `diagonal`
  // is. It's the diagonal. Obviously. Took a whiteboard and a lot of swearing.
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

/** The known key closest to `key`, when it is close enough to be a likely typo. */
function suggest(key: string, known: string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of known) {
    const distance = editDistance(key.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return bestDistance <= Math.max(2, Math.floor(key.length / 4)) ? best : undefined;
}

function walk(value: unknown, schema: z.ZodType, path: string, found: UnknownManifestKey[]): void {
  const def = defOf(unwrap(schema));

  if (def.type === "object" && def.shape && value !== null && typeof value === "object" && !Array.isArray(value)) {
    const known = Object.keys(def.shape);
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      const childSchema = def.shape[key];
      if (childSchema) {
        walk(child, childSchema, childPath, found);
      } else {
        found.push({ path: childPath, suggestion: suggest(key, known) });
      }
    }
  } else if (def.type === "array" && def.element && Array.isArray(value)) {
    value.forEach((item, i) => walk(item, def.element!, `${path}[${i}]`, found));
  } else if (def.type === "record" && def.valueType && value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) walk(child, def.valueType, `${path}.${key}`, found);
  }
}

/**
 * Lists the keys in a raw `plugin.json` object that {@link PluginManifestSchema} doesn't know, at any depth.
 * Values of the wrong type are left to the schema's own errors.
 */
export function findUnknownManifestKeys(raw: unknown): UnknownManifestKey[] {
  const found: UnknownManifestKey[] = [];
  walk(raw, PluginManifestSchema, "", found);
  return found;
}

/** A warning line for an unknown key, for `wefter plugin validate`. */
export function describeUnknownManifestKey(key: UnknownManifestKey): string {
  return (
    `plugin.json key "${key.path}" is not known to this Wefter CLI and is ignored` +
    (key.suggestion ? ` (did you mean "${key.suggestion}"?)` : "") +
    "."
  );
}
