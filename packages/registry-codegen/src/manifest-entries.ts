import { readFileSync, writeFileSync } from "node:fs";
import type { DiscoveredPlugin } from "./scan-plugins.js";
import type {
  IntentFilter,
  IntentFilterData,
  ManifestEntry,
  ManifestMetaData,
  PluginManifest,
  QueryIntent,
} from "./schema/plugin-schema.js";

const START = "<!-- WEFTER-COMPONENTS-START -->";
const END = "<!-- WEFTER-COMPONENTS-END -->";

/** The manifest tag written for each entry type. */
const TAG_BY_TYPE: Record<ManifestEntry["type"], string> = {
  activity: "activity",
  service: "service",
  receiver: "receiver",
  provider: "provider",
};

/**
 * Components and provider authorities the shell's own manifest declares. A plugin entry with the same name
 * or authority would make Gradle's manifest merger fail, so sync stops first.
 */
const SHELL_COMPONENT_NAMES = new Set([".MainActivity", ".WefterFileProvider"]);
const SHELL_AUTHORITIES = new Set(["${applicationId}.wefter.files"]);

/** Matches `${key}` placeholders, which are filled from `pluginConfig` in `wefter.config.json`. */
const PLACEHOLDER_PATTERN = /\$\{([^}]+)\}/g;

/**
 * Placeholders left in the manifest for Gradle's manifest merger, which fills them per build flavor.
 * `${applicationId}` becomes each environment's app id, so a scheme such as `${applicationId}.auth` differs
 * between development and production builds.
 */
const GRADLE_PLACEHOLDERS = new Set(["applicationId"]);

/**
 * Replaces every `${key}` in `value` with the matching `pluginConfig` value. Gradle's own placeholders
 * (such as `${applicationId}`) are kept as they are.
 *
 * @param context Describes where the value came from, for the error message.
 * @throws {Error} When a referenced key is missing, explaining how to add it.
 */
export function resolvePlaceholders(value: string, pluginConfig: Record<string, string>, context: string): string {
  return value.replace(PLACEHOLDER_PATTERN, (match, key: string) => {
    if (GRADLE_PLACEHOLDERS.has(key)) return match;
    const resolved = pluginConfig[key];
    if (resolved === undefined) {
      throw new Error(
        `${context} references "\${${key}}", but wefter.config.json's "pluginConfig" has no "${key}" key. ` +
          `Add it (e.g. { "pluginConfig": { "${key}": "your-value" } }) and re-run \`wefter sync\`.`,
      );
    }
    return resolved;
  });
}

/**
 * Every value in a manifest entry that may hold `${key}` placeholders: its intent filters' `<data>`
 * attributes, a provider's `authorities`, and its `<meta-data>` values and resources.
 */
function placeholderValues(entry: ManifestEntry): string[] {
  return [
    ...entry.intentFilters.flatMap((filter) => Object.values(filter.data ?? {})),
    entry.authorities,
    ...(entry.metaData ?? []).flatMap((m) => [m.value, m.resource]),
  ].filter((value): value is string => typeof value === "string");
}

/**
 * Lists the `pluginConfig` keys a plugin's manifest references (in its components, application-level
 * `<meta-data>` and `<queries>` intents), leaving out Gradle's own placeholders.
 */
export function extractRequiredPluginConfigKeys(manifest: PluginManifest): string[] {
  const values = [
    ...(manifest.android?.manifestEntries ?? []).flatMap(placeholderValues),
    ...(manifest.android?.metaData ?? []).flatMap((m) => [m.value, m.resource]),
    ...(manifest.android?.queries?.intents ?? []).flatMap((intent) => Object.values(intent.data ?? {})),
  ].filter((value): value is string => typeof value === "string");
  const keys = new Set<string>();
  for (const value of values) {
    for (const match of value.matchAll(PLACEHOLDER_PATTERN)) {
      if (!GRADLE_PLACEHOLDERS.has(match[1])) keys.add(match[1]);
    }
  }
  return [...keys];
}

/** Escapes text for an XML attribute value. */
function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Resolves placeholders in every attribute of an intent filter's `<data>` element. */
function resolveIntentFilterData(
  data: IntentFilterData | undefined,
  pluginConfig: Record<string, string>,
  context: string,
): IntentFilterData | undefined {
  if (!data) return undefined;
  const resolved: IntentFilterData = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    (resolved as Record<string, string>)[key] = resolvePlaceholders(value, pluginConfig, context);
  }
  return resolved;
}

/** Renders an `<intent-filter>` element. */
function renderIntentFilter(filter: IntentFilter): string {
  const lines = [`            <intent-filter>`, `                <action android:name="${filter.action}" />`];
  for (const category of filter.categories) {
    lines.push(`                <category android:name="${category}" />`);
  }
  if (filter.data && Object.keys(filter.data).length > 0) {
    const attrs = Object.entries(filter.data)
      .map(([key, value]) => `android:${key}="${value}"`)
      .join(" ");
    lines.push(`                <data ${attrs} />`);
  }
  lines.push(`            </intent-filter>`);
  return lines.join("\n");
}

/** Renders a `<meta-data>` element, indented by `indent` spaces. */
function renderMetaData(metaData: ManifestMetaData, indent = 12): string {
  const valueAttr =
    metaData.resource !== undefined
      ? `android:resource="${escapeAttribute(metaData.resource)}"`
      : `android:value="${escapeAttribute(metaData.value ?? "")}"`;
  return `${" ".repeat(indent)}<meta-data android:name="${escapeAttribute(metaData.name)}" ${valueAttr} />`;
}

/**
 * Renders one component element (`<activity>`, `<service>`, `<receiver>` or `<provider>`) with the
 * attributes of its type, its `<meta-data>` and its intent filters.
 */
function renderManifestEntry(entry: ManifestEntry): string {
  const tag = TAG_BY_TYPE[entry.type];
  const children = [
    ...(entry.metaData ?? []).map((m) => renderMetaData(m)),
    ...entry.intentFilters.map(renderIntentFilter),
  ];
  const childBlock = children.length > 0 ? `\n${children.join("\n")}\n        ` : "";
  const attributes: Array<[string, string | boolean | undefined]> = [
    ["name", entry.name],
    ["launchMode", entry.launchMode],
    ["foregroundServiceType", entry.foregroundServiceType],
    ["authorities", entry.authorities],
    ["grantUriPermissions", entry.grantUriPermissions],
    ["exported", entry.exported],
  ];
  const lines = attributes
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `            android:${name}="${value}"`);
  lines[lines.length - 1] += `>${childBlock}</${tag}>`;
  return [`        <${tag}`, ...lines].join("\n");
}

/**
 * Checks that no two components share a class name or provider authority, between plugins or with the
 * shell's own components. Gradle's manifest merger would otherwise fail, or one plugin would silently get
 * the other's provider.
 *
 * @throws {Error} Naming the plugins and the clashing name or authority.
 */
function checkManifestEntryClashes(plugins: DiscoveredPlugin[]): void {
  const owners = new Map<string, string>();
  const issues: string[] = [];
  const claim = (key: string, label: string, plugin: string, shellOwned: boolean) => {
    if (shellOwned) {
      issues.push(`Plugin "${plugin}" declares ${label}, which the Wefter shell already declares.`);
      return;
    }
    const owner = owners.get(key);
    if (owner === undefined) owners.set(key, plugin);
    else issues.push(`Plugins "${owner}" and "${plugin}" both declare ${label}.`);
  };
  for (const plugin of plugins) {
    for (const entry of plugin.manifest.android?.manifestEntries ?? []) {
      const name = plugin.manifest.name;
      claim(`name:${entry.name}`, `the component "${entry.name}"`, name, SHELL_COMPONENT_NAMES.has(entry.name));
      if (entry.authorities !== undefined) {
        for (const authority of entry.authorities.split(";")) {
          claim(
            `authority:${authority}`,
            `the provider authority "${authority}"`,
            name,
            SHELL_AUTHORITIES.has(authority),
          );
        }
      }
    }
  }
  if (issues.length > 0) {
    throw new Error(
      `Android manifest entries clash:\n${issues.map((i) => `  - ${i}`).join("\n")}\n` +
        `Each component class and provider authority can be declared once. Plugins that share files can use ` +
        `the shell's WefterFileProvider (WefterFiles.uriFor) instead of declaring their own.`,
    );
  }
}

/** A component a plugin added to `AndroidManifest.xml`. */
export interface MergedManifestEntry {
  pluginName: string;
  type: ManifestEntry["type"];
  name: string;
  exported: boolean;
}

/**
 * Writes the components (activities, services, receivers and providers, with their intent filters and
 * `<meta-data>`) that plugins declare into `AndroidManifest.xml`, between the `WEFTER-COMPONENTS` markers.
 * The markers are created before `</application>` the first time. `${key}` placeholders are filled from
 * `pluginConfig`.
 *
 * @returns The entries that were written.
 * @throws {Error} When two components share a class name or provider authority, or a placeholder has no
 * `pluginConfig` value.
 */
export function mergeManifestEntries(
  plugins: DiscoveredPlugin[],
  manifestPath: string,
  pluginConfig: Record<string, string> = {},
): MergedManifestEntry[] {
  checkManifestEntryClashes(plugins);
  const added: MergedManifestEntry[] = [];
  const blocks: string[] = [];

  for (const plugin of plugins) {
    for (const entry of plugin.manifest.android?.manifestEntries ?? []) {
      const context = `Plugin "${plugin.manifest.name}"'s manifestEntries entry "${entry.name}"`;
      const resolve = (value: string | undefined) =>
        value === undefined ? undefined : resolvePlaceholders(value, pluginConfig, context);
      const resolvedEntry: ManifestEntry = {
        ...entry,
        authorities: resolve(entry.authorities),
        metaData: (entry.metaData ?? []).map((m) => ({ ...m, value: resolve(m.value), resource: resolve(m.resource) })),
        intentFilters: entry.intentFilters.map((filter) => ({
          ...filter,
          data: resolveIntentFilterData(filter.data, pluginConfig, context),
        })),
      };

      blocks.push(renderManifestEntry(resolvedEntry));
      added.push({ pluginName: plugin.manifest.name, type: entry.type, name: entry.name, exported: entry.exported });
    }
  }

  const block = `${START}\n${blocks.join("\n")}\n    ${END}`;
  const current = readFileSync(manifestPath, "utf-8");

  const updated = current.includes(START)
    ? current.replace(new RegExp(`${START}[\\s\\S]*?${END}`), block)
    : current.replace(/(<\/application>)/, `\n${block}\n    $1`);

  writeFileSync(manifestPath, updated);

  return added;
}

const METADATA_START = "<!-- WEFTER-METADATA-START -->";
const METADATA_END = "<!-- WEFTER-METADATA-END -->";
const QUERIES_START = "<!-- WEFTER-QUERIES-START -->";
const QUERIES_END = "<!-- WEFTER-QUERIES-END -->";

/** The app's own value for an application-level `<meta-data>`, or `null` to leave a plugin's out. */
export type AppMetaDataOverride = { value: string } | { resource: string } | null;

/** An application-level `<meta-data>` element written to `AndroidManifest.xml`, and who asked for it. */
export interface MergedMetaData {
  name: string;
  value?: string;
  resource?: string;
  /** The plugins that declare it; empty when only the app sets it. */
  pluginNames: string[];
}

/** The application-level `<meta-data>` and `<queries>` written to `AndroidManifest.xml`. */
export interface MergedApplicationExtras {
  metaData: MergedMetaData[];
  queries: { packages: string[]; intents: QueryIntent[] };
}

/**
 * Merges plugins' application-level `<meta-data>` (with `${key}` placeholders filled from `pluginConfig`)
 * and applies the app's overrides: a value replaces the plugins', `null` leaves the element out. Two plugins
 * may declare the same name only with the same value.
 *
 * @throws {Error} Naming the plugins when they give one name different values, or a placeholder has no
 * `pluginConfig` value.
 */
export function mergeApplicationMetaData(
  plugins: DiscoveredPlugin[],
  pluginConfig: Record<string, string> = {},
  overrides: Record<string, AppMetaDataOverride> = {},
): MergedMetaData[] {
  const merged = new Map<string, MergedMetaData>();
  const conflicts: string[] = [];
  for (const plugin of plugins) {
    const pluginName = plugin.manifest.name;
    for (const metaData of plugin.manifest.android?.metaData ?? []) {
      const context = `Plugin "${pluginName}"'s android.metaData "${metaData.name}"`;
      const value =
        metaData.value === undefined ? undefined : resolvePlaceholders(metaData.value, pluginConfig, context);
      const resource =
        metaData.resource === undefined ? undefined : resolvePlaceholders(metaData.resource, pluginConfig, context);
      const existing = merged.get(metaData.name);
      if (existing === undefined) {
        merged.set(metaData.name, { name: metaData.name, value, resource, pluginNames: [pluginName] });
      } else if (existing.value === value && existing.resource === resource) {
        existing.pluginNames.push(pluginName);
      } else if (!(metaData.name in overrides)) {
        conflicts.push(
          `"${metaData.name}": ${existing.pluginNames.map((p) => `"${p}"`).join(", ")} and "${pluginName}" give it ` +
            `different values.`,
        );
      }
    }
  }
  if (conflicts.length > 0) {
    throw new Error(
      `Android meta-data conflict:\n${conflicts.map((c) => `  - ${c}`).join("\n")}\n` +
        `Choose the value for the app in wefter.config.json's "android": { "metaData": { "<name>": { "value": "…" } } }, ` +
        `or remove one of the plugins.`,
    );
  }
  for (const [name, override] of Object.entries(overrides)) {
    if (override === null) {
      merged.delete(name);
      continue;
    }
    const pluginNames = merged.get(name)?.pluginNames ?? [];
    merged.set(
      name,
      "value" in override
        ? { name, value: override.value, pluginNames }
        : { name, resource: override.resource, pluginNames },
    );
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Merges plugins' `<queries>`: package names without repeats, sorted, and intents without repeats, in the
 * order plugins declare them. `${key}` placeholders in intent `<data>` are filled from `pluginConfig`.
 */
export function mergeQueries(
  plugins: DiscoveredPlugin[],
  pluginConfig: Record<string, string> = {},
): MergedApplicationExtras["queries"] {
  const packages = new Set<string>();
  const intents = new Map<string, QueryIntent>();
  for (const plugin of plugins) {
    const queries = plugin.manifest.android?.queries;
    for (const name of queries?.packages ?? []) packages.add(name);
    for (const intent of queries?.intents ?? []) {
      const context = `Plugin "${plugin.manifest.name}"'s android.queries intent "${intent.action}"`;
      const resolved: QueryIntent = {
        action: intent.action,
        categories: intent.categories ?? [],
        data: resolveIntentFilterData(intent.data, pluginConfig, context),
      };
      if (resolved.data === undefined) delete resolved.data;
      intents.set(JSON.stringify(resolved), resolved);
    }
  }
  return { packages: [...packages].sort(), intents: [...intents.values()] };
}

/** Renders one `<intent>` of `<queries>`. */
function renderQueryIntent(intent: QueryIntent): string {
  const lines = [`        <intent>`, `            <action android:name="${escapeAttribute(intent.action)}" />`];
  for (const category of intent.categories ?? []) {
    lines.push(`            <category android:name="${escapeAttribute(category)}" />`);
  }
  const data = Object.entries(intent.data ?? {}).filter(([, value]) => value !== undefined);
  if (data.length > 0) {
    lines.push(
      `            <data ${data.map(([key, value]) => `android:${key}="${escapeAttribute(value!)}"`).join(" ")} />`,
    );
  }
  lines.push(`        </intent>`);
  return lines.join("\n");
}

/** Renders the `<queries>` element, or nothing when there is nothing to query. */
function renderQueries(queries: MergedApplicationExtras["queries"]): string[] {
  if (queries.packages.length === 0 && queries.intents.length === 0) return [];
  return [
    `    <queries>`,
    ...queries.packages.map((name) => `        <package android:name="${escapeAttribute(name)}" />`),
    ...queries.intents.map(renderQueryIntent),
    `    </queries>`,
  ];
}

/** Replaces the text between `start` and `end`, or inserts the block with `insert` the first time. */
function replaceBlock(
  content: string,
  start: string,
  end: string,
  block: string,
  insert: (c: string) => string,
): string {
  return content.includes(start)
    ? content.replace(new RegExp(`${start}[\\s\\S]*?${end}`), () => block)
    : insert(content);
}

/**
 * Writes plugins' application-level `<meta-data>` and `<queries>` into `AndroidManifest.xml`, between the
 * `WEFTER-METADATA` markers (inside `<application>`) and the `WEFTER-QUERIES` markers (before it). Projects
 * made before the markers existed get them the first time.
 *
 * @returns What was written, for the sync summary and audit.
 * @throws {Error} When plugins give one meta-data name different values, or a placeholder has no
 * `pluginConfig` value.
 */
export function mergeApplicationExtras(
  plugins: DiscoveredPlugin[],
  manifestPath: string,
  pluginConfig: Record<string, string> = {},
  metaDataOverrides: Record<string, AppMetaDataOverride> = {},
): MergedApplicationExtras {
  const metaData = mergeApplicationMetaData(plugins, pluginConfig, metaDataOverrides);
  const queries = mergeQueries(plugins, pluginConfig);

  const metaDataBlock = [METADATA_START, ...metaData.map((m) => renderMetaData(m, 8)), `        ${METADATA_END}`].join(
    "\n",
  );
  const queriesBlock = [QUERIES_START, ...renderQueries(queries), `    ${QUERIES_END}`].join("\n");

  let content = readFileSync(manifestPath, "utf-8");
  content = replaceBlock(content, METADATA_START, METADATA_END, metaDataBlock, (c) =>
    c.replace(/<\/application>/, () => `    ${metaDataBlock}\n    </application>`),
  );
  content = replaceBlock(content, QUERIES_START, QUERIES_END, queriesBlock, (c) =>
    c.replace(/([ \t]*)<application(?=[\s>])/, (_, indent: string) => `    ${queriesBlock}\n\n${indent}<application`),
  );
  writeFileSync(manifestPath, content);

  return { metaData, queries };
}
