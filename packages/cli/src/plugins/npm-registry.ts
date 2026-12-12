const NPM_REGISTRY = "https://registry.npmjs.org";

/** What the registry says about a package version. */
export interface NpmPackageInfo {
  name: string;
  version: string;
  description?: string;
}

/**
 * Looks up a package on the public npm registry.
 *
 * @param spec A name with an optional version or tag, for example `@scope/name@1.2.0`. Without one,
 * `latest` is used.
 * @throws {Error} When the package does not exist or the registry fails.
 */
export async function fetchNpmPackageInfo(spec: string): Promise<NpmPackageInfo> {
  const atIdx = spec.lastIndexOf("@");
  let pkgName: string;
  let versionOrTag: string | undefined;

  if (atIdx > 0) {
    pkgName = spec.slice(0, atIdx);
    versionOrTag = spec.slice(atIdx + 1) || undefined;
  } else {
    pkgName = spec;
    versionOrTag = undefined;
  }

  const encodedName = pkgName.replace("/", "%2F");
  const url = versionOrTag
    ? `${NPM_REGISTRY}/${encodedName}/${encodeURIComponent(versionOrTag)}`
    : `${NPM_REGISTRY}/${encodedName}/latest`;

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
  });

  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(`Package "${spec}" was not found on the npm registry.`);
    }
    throw new Error(`npm registry returned HTTP ${res.status} for "${spec}".`);
  }

  const data = (await res.json()) as { name?: string; version?: string; description?: string };

  if (!data.name || !data.version) {
    throw new Error(`Unexpected registry response for "${spec}" — missing name or version field.`);
  }

  return {
    name: data.name,
    version: data.version,
    description: data.description,
  };
}

/** The npm keyword Wefter plugins publish with, so `wefter search` can find them. */
export const PLUGIN_KEYWORD = "wefter-plugin";

/** A plugin package found on npm. */
export interface NpmPluginSearchResult {
  name: string;
  version: string;
  description?: string;
  /** The package's npm page. */
  npmUrl?: string;
}

/**
 * Searches the public npm registry for packages with the `wefter-plugin` keyword matching `term`, best
 * matches first.
 *
 * @throws {Error} When the registry can't be reached or fails.
 */
export async function searchNpmPlugins(term: string, size = 20): Promise<NpmPluginSearchResult[]> {
  const text = `keywords:${PLUGIN_KEYWORD}${term.trim() ? ` ${term.trim()}` : ""}`;
  const url = `${NPM_REGISTRY}/-/v1/search?text=${encodeURIComponent(text)}&size=${size}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`npm registry returned HTTP ${res.status} for the search.`);
  const data = (await res.json()) as {
    objects?: Array<{
      package?: { name?: string; version?: string; description?: string; links?: { npm?: string } };
    }>;
  };
  return (data.objects ?? [])
    .map((o) => o.package)
    .filter((p): p is { name: string; version: string; description?: string; links?: { npm?: string } } =>
      Boolean(p?.name && p.version),
    )
    .map((p) => ({ name: p.name, version: p.version, description: p.description, npmUrl: p.links?.npm }));
}
