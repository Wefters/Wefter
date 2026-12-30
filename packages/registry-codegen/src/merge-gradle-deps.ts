import { readFileSync, writeFileSync } from "node:fs";
import type { DiscoveredPlugin } from "./scan-plugins.js";

const START = "// WEFTER-PLUGIN-DEPS-START";
const END = "// WEFTER-PLUGIN-DEPS-END";

/** The parts of a `group:artifact:version` Gradle coordinate. */
interface ParsedCoordinate {
  group: string;
  artifact: string;
  version: string;
}

/** A parsed coordinate and the plugin that declared it. */
interface DeclaredCoordinate extends ParsedCoordinate {
  raw: string;
  pluginName: string;
}

/** Splits a `group:artifact:version` coordinate, or returns `null` when it has another shape. */
function parseCoordinate(raw: string): ParsedCoordinate | null {
  const parts = raw.split(":");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) return null;
  const [group, artifact, version] = parts;
  return { group, artifact, version };
}

/** The first dot-separated part of a version. */
function majorVersion(version: string): string {
  return version.split(".")[0] ?? version;
}

/** Compares dotted numeric versions. Falls back to string order when a part is not a number. */
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (Number.isNaN(na) || Number.isNaN(nb)) return a === b ? 0 : a > b ? 1 : -1;
    if (na !== nb) return na - nb;
  }
  return 0;
}

/** The dependencies to write, and the problems found among them. */
export interface GradleMergeResult {
  /** Platforms (BoMs) to write, as `group:artifact:version`, after the app's pins. */
  platforms: string[];
  /** Library coordinates to write: `group:artifact:version`, or `group:artifact` when a platform sets the version. */
  deps: string[];
  /** Libraries used at different major versions; the highest version is written. */
  conflicts: string[];
  /** Problems that stop the sync: a platform at two versions, or a versionless library no platform covers. */
  errors: string[];
}

/** A plugin's `gradle` entries, split into platforms and library coordinates. */
export function splitGradleDependencies(plugin: DiscoveredPlugin): { platforms: string[]; libraries: string[] } {
  const platforms: string[] = [];
  const libraries: string[] = [];
  for (const dep of plugin.manifest.nativeDependencies?.android?.gradle ?? []) {
    if (typeof dep === "string") libraries.push(dep);
    else platforms.push(dep.platform);
  }
  return { platforms, libraries };
}

/** Whether a library in `group` gets its version from a platform in `platformGroup` (the same group or one below it). */
function platformCovers(platformGroup: string, group: string): boolean {
  return group === platformGroup || group.startsWith(`${platformGroup}.`);
}

/**
 * Combines the Gradle dependencies of all plugins.
 *
 * - Platforms (BoMs) are combined by `group:artifact`. Two plugins using different versions of one platform
 *   is an error, since either version can break the other plugin at runtime, unless the app pins the
 *   version in `platformPins` (`"group:artifact": "version"`), which always wins.
 * - Libraries used by several plugins get the highest version; different major versions are reported as
 *   conflicts. A `group:artifact` without a version must be covered by a platform of the same group (or a
 *   group above it), or it is an error.
 * - Coordinates that are neither shape are kept as they are.
 */
export function computeGradleMerge(
  plugins: DiscoveredPlugin[],
  platformPins: Record<string, string> = {},
): GradleMergeResult {
  const errors: string[] = [];
  const platformVersions = new Map<string, Array<{ version: string; pluginName: string }>>();
  const declared: { raw: string; pluginName: string }[] = [];
  for (const plugin of plugins) {
    const pluginName = plugin.manifest.name;
    const { platforms, libraries } = splitGradleDependencies(plugin);
    for (const raw of platforms) {
      const parsed = parseCoordinate(raw);
      if (!parsed) {
        errors.push(
          `Plugin "${pluginName}" declares the Gradle platform "${raw}", which isn't "group:artifact:version".`,
        );
        continue;
      }
      const key = `${parsed.group}:${parsed.artifact}`;
      platformVersions.set(key, [...(platformVersions.get(key) ?? []), { version: parsed.version, pluginName }]);
    }
    for (const raw of libraries) declared.push({ raw, pluginName });
  }

  const platforms: string[] = [];
  for (const [key, uses] of platformVersions) {
    const pinned = platformPins[key];
    const versions = [...new Set(uses.map((u) => u.version))];
    if (pinned === undefined && versions.length > 1) {
      errors.push(
        `Gradle platform "${key}" is used at different versions: ${uses.map((u) => `plugin "${u.pluginName}" uses ${u.version}`).join(", ")}. ` +
          `Choose one in wefter.config.json's "android": { "platformVersions": { "${key}": "<version>" } }.`,
      );
      continue;
    }
    platforms.push(`${key}:${pinned ?? versions[0]}`);
  }
  const platformGroups = [...platformVersions.keys()].map((key) => key.split(":")[0]);

  const byKey = new Map<string, DeclaredCoordinate[]>();
  const versionless = new Map<string, string[]>();
  const opaque: string[] = [];

  for (const { raw, pluginName } of declared) {
    const parts = raw.split(":");
    if (parts.length === 2 && parts.every((p) => p.length > 0)) {
      versionless.set(raw, [...(versionless.get(raw) ?? []), pluginName]);
      continue;
    }
    const parsed = parseCoordinate(raw);
    if (!parsed) {
      if (!opaque.includes(raw)) opaque.push(raw);
      continue;
    }
    const key = `${parsed.group}:${parsed.artifact}`;
    const list = byKey.get(key) ?? [];
    list.push({ ...parsed, raw, pluginName });
    byKey.set(key, list);
  }

  const conflicts: string[] = [];
  const deps: string[] = [...opaque];

  for (const [key, declarations] of byKey) {
    const distinctVersions = [...new Set(declarations.map((d) => d.version))];
    if (distinctVersions.length > 1 && new Set(distinctVersions.map(majorVersion)).size > 1) {
      const bySource = declarations.map((d) => `${d.pluginName}@${d.version}`).join(", ");
      conflicts.push(
        `${key}: declared at different major versions across plugins (${bySource}) — highest version wins.`,
      );
    }
    const winner = declarations.reduce((best, d) => (compareVersions(d.version, best.version) > 0 ? d : best));
    deps.push(winner.raw);
  }

  for (const [key, pluginNames] of versionless) {
    if (byKey.has(key)) continue;
    const group = key.split(":")[0];
    if (!platformGroups.some((platformGroup) => platformCovers(platformGroup, group))) {
      errors.push(
        `Plugin ${pluginNames.map((n) => `"${n}"`).join(", ")} declares "${key}" without a version, but no plugin ` +
          `declares a Gradle platform (BoM) for "${group}" to give it one. Add the version, or a ` +
          `{ "platform": "…" } entry.`,
      );
      continue;
    }
    deps.push(key);
  }

  return { platforms, deps, conflicts, errors };
}

/** A plugin's local `.aar`, copied into the app module, as a path relative to `app/`. */
export type AarPath = string;

/**
 * Writes the merged plugin dependencies into `build.gradle.kts`, between the `WEFTER-PLUGIN-DEPS`
 * markers: platforms first, then libraries, then local `.aar` files (`aarPaths`, relative to the app
 * module). The markers are created at the top of `dependencies { }` the first time.
 *
 * @returns What was written: `platform(…)`, coordinates, and `files(…)`.
 * @throws {Error} When {@link computeGradleMerge} finds errors.
 */
export function mergeGradleDeps(
  plugins: DiscoveredPlugin[],
  buildGradlePath: string,
  options: { platformPins?: Record<string, string>; aarPaths?: AarPath[] } = {},
): string[] {
  const { platforms, deps, errors } = computeGradleMerge(plugins, options.platformPins);
  if (errors.length > 0) {
    throw new Error(`Gradle dependencies can't be merged:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  }
  const aars = options.aarPaths ?? [];

  const lines = [
    ...platforms.map((p) => `    implementation(platform("${p}"))`),
    ...deps.map((d) => `    implementation("${d}")`),
    ...aars.map((path) => `    implementation(files("${path}"))`),
  ].join("\n");
  const block = `${START}\n${lines}\n    ${END}`;
  const current = readFileSync(buildGradlePath, "utf-8");

  const updated = current.includes(START)
    ? current.replace(new RegExp(`${START}[\\s\\S]*?${END}`), () => block)
    : current.replace("dependencies {", () => `dependencies {\n${block}`);

  writeFileSync(buildGradlePath, updated);

  return [...platforms.map((p) => `platform(${p})`), ...deps, ...aars.map((path) => `files(${path})`)];
}

const REPOSITORIES_START = "// WEFTER-MAVEN-REPOSITORIES-START";
const REPOSITORIES_END = "// WEFTER-MAVEN-REPOSITORIES-END";

/** Google's and Maven Central's URLs, which every Wefter app already uses. */
const DEFAULT_REPOSITORIES = new Set([
  "https://dl.google.com/dl/android/maven2",
  "https://repo.maven.apache.org/maven2",
  "https://repo1.maven.org/maven2",
]);

/** Environment variables holding a repository's username and password, named in the app's config. */
export interface RepositoryCredentials {
  usernameEnv: string;
  passwordEnv: string;
}

/** An extra Maven repository and the plugins that need it. */
export interface MergedRepository {
  url: string;
  pluginNames: string[];
}

/** A repository URL without a trailing `/`, so the same repository is listed once. */
function normalizeRepositoryUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

/** The extra Maven repositories of all plugins, without repeats or Google and Maven Central, in declared order. */
export function collectMavenRepositories(plugins: DiscoveredPlugin[]): MergedRepository[] {
  const byUrl = new Map<string, MergedRepository>();
  for (const plugin of plugins) {
    for (const repository of plugin.manifest.nativeDependencies?.android?.repositories ?? []) {
      const url = normalizeRepositoryUrl(repository.url);
      if (DEFAULT_REPOSITORIES.has(url)) continue;
      const merged = byUrl.get(url) ?? { url, pluginNames: [] };
      if (!merged.pluginNames.includes(plugin.manifest.name)) merged.pluginNames.push(plugin.manifest.name);
      byUrl.set(url, merged);
    }
  }
  return [...byUrl.values()];
}

/** Renders one `maven { }` block, reading credentials from environment variables when the app names them. */
function renderRepository(url: string, credentials: RepositoryCredentials | undefined): string {
  const lines = [`        maven {`, `            url = uri("${url}")`];
  if (credentials) {
    lines.push(
      `            credentials {`,
      `                username = System.getenv("${credentials.usernameEnv}")`,
      `                password = System.getenv("${credentials.passwordEnv}")`,
      `            }`,
    );
  }
  lines.push(`        }`);
  return lines.join("\n");
}

/**
 * Writes plugins' extra Maven repositories into `settings.gradle.kts`, between the
 * `WEFTER-MAVEN-REPOSITORIES` markers in `dependencyResolutionManagement.repositories`, after Google and
 * Maven Central. `credentials` (by repository URL) come from the app's config and name environment
 * variables, so no secret is written into the project.
 *
 * @returns The repositories that were written.
 */
export function mergeMavenRepositories(
  plugins: DiscoveredPlugin[],
  settingsGradlePath: string,
  credentials: Record<string, RepositoryCredentials> = {},
): MergedRepository[] {
  const repositories = collectMavenRepositories(plugins);
  const normalizedCredentials = new Map(
    Object.entries(credentials).map(([url, value]) => [normalizeRepositoryUrl(url), value]),
  );
  const block = [
    REPOSITORIES_START,
    ...repositories.map((r) => renderRepository(r.url, normalizedCredentials.get(r.url))),
    `        ${REPOSITORIES_END}`,
  ].join("\n");

  const current = readFileSync(settingsGradlePath, "utf-8");
  let updated: string;
  if (current.includes(REPOSITORIES_START)) {
    updated = current.replace(new RegExp(`${REPOSITORIES_START}[\\s\\S]*?${REPOSITORIES_END}`), () => block);
  } else {
    updated = current.replace(
      /(dependencyResolutionManagement\s*\{\s*repositories\s*\{[^}]*?)(\n\s*\})/,
      (_, head: string, close: string) => `${head}\n        ${block}${close}`,
    );
  }
  writeFileSync(settingsGradlePath, updated);
  return repositories;
}
