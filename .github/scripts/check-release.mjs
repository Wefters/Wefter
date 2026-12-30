/* global console, fetch, process */

/**
 * Stops a release that can't be right, before anything is built or published.
 *
 *   BETA=false REF=refs/heads/master node .github/scripts/check-release.mjs cli
 *
 * Prints `version` and `tag` for the workflow.
 */

import { appendFileSync, readFileSync } from "node:fs";

const [name] = process.argv.slice(2);
const isBeta = process.env.BETA === "true";
const errors = [];

/** Reads the `package.json` of a package in this repository. */
function readPackage(folder) {
  return JSON.parse(readFileSync(`packages/${folder}/package.json`, "utf8"));
}

/** The versions of a package on npm; empty for a package that isn't there. */
async function publishedVersions(packageName) {
  const response = await fetch(`https://registry.npmjs.org/${packageName.replace("/", "%2f")}`);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${packageName}`);
  return Object.keys((await response.json()).versions);
}

const pkg = readPackage(name);
const versions = await publishedVersions(pkg.name);

if (versions.includes(pkg.version))
  errors.push(`${pkg.name}@${pkg.version} is already on npm; raise the version first.`);
if (pkg.version.includes("-") !== isBeta) {
  errors.push(
    isBeta
      ? `${pkg.version} is not a pre-release version, such as 1.2.0-beta.0; turn "beta" off or change the version.`
      : `${pkg.version} is a pre-release version; turn "beta" on or change the version.`,
  );
}
if (!isBeta && process.env.REF !== "refs/heads/master")
  errors.push("Releases that aren't a beta are published from master.");

// `wefter init` installs exactly these versions, so they must be there first.
if (name === "cli") {
  for (const folder of ["core", "devtools"]) {
    const other = readPackage(folder);
    if (!(await publishedVersions(other.name)).includes(other.version)) {
      errors.push(`${other.name}@${other.version} is not on npm yet; publish it before the CLI.`);
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.log(`::error::${error}`);
  process.exit(1);
}

console.log(`Ready to publish ${pkg.name}@${pkg.version}`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${pkg.version}\ntag=${name}-v${pkg.version}\n`);
}
