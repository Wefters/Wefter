/**
 * `wefter search`: finds Wefter plugins on npm by the `wefter-plugin` keyword. Official `@wefterjs/*`
 * plugins are listed first.
 */

import { isOfficialPackage } from "@wefterjs/registry-codegen";
import { searchNpmPlugins, type NpmPluginSearchResult } from "../plugins/npm-registry.js";

/** A plugin found by {@link search}. */
export interface SearchResultItem extends NpmPluginSearchResult {
  /** Whether it is an official `@wefterjs/*` plugin. */
  official: boolean;
}

/** Searches npm for plugins matching `term`; official plugins first, otherwise in npm's order. */
export async function search(term: string): Promise<SearchResultItem[]> {
  const results = (await searchNpmPlugins(term)).map((r) => ({ ...r, official: isOfficialPackage(r.name) }));
  return [...results.filter((r) => r.official), ...results.filter((r) => !r.official)];
}
