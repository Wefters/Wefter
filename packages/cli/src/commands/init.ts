/**
 * `wefter init`: adds Wefter to an existing web project. It asks for the app id, name and build folder,
 * then writes `wefter.config.json`, adds the Wefter packages to `package.json`, records the answers in
 * `.env` and ignores `.wefter/` in git.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import chalk from "chalk";
import { WefterConfigSchema } from "../config/wefter-config-schema.js";
import { runTransactionalSync } from "../utils/transactional-sync.js";
import { CLI_VERSION, CORE_VERSION, DEVTOOLS_VERSION } from "../internal/version.js";

/** Package managers `init` can detect. */
export type PackageManager = "npm" | "yarn" | "pnpm";

/** Asks a question and resolves with the answer, or `defaultValue` when the answer is empty. */
export type PromptFn = (question: string, defaultValue: string) => Promise<string>;

/** Versions of the Wefter packages to add; default to the versions this CLI was built with. */
export interface InitVersions {
  coreVersion?: string;
  cliVersion?: string;
  devtoolsVersion?: string;
}

/** What `init` wrote and the answers it used. */
export interface InitResult {
  configPath: string;
  packageManager: PackageManager;
  envWritten: boolean;
  gitignoreUpdated: boolean;
  /** The entries added to `.gitignore`, such as `.wefter/` and `build/`. */
  gitignoreEntries: string[];
  appId: string;
  appName: string;
  webDir: string;
}

/** Lockfiles that identify each package manager. */
const LOCKFILES: { file: string; packageManager: PackageManager }[] = [
  { file: "package-lock.json", packageManager: "npm" },
  { file: "yarn.lock", packageManager: "yarn" },
  { file: "pnpm-lock.yaml", packageManager: "pnpm" },
];

/** Where `wefter build` puts built apps unless the web app already uses that folder. */
const DEFAULT_BUILD_OUTPUT = "build";

/**
 * The build output folder for a project whose web app builds into `webDir`: `build`, or `native-build` when
 * the web app itself builds into `build` (as Create React App does).
 */
function buildOutputFor(webDir: string): string {
  const first = webDir.replace(/^\.\//, "").split(/[\\/]/)[0];
  return first === DEFAULT_BUILD_OUTPUT ? "native-build" : DEFAULT_BUILD_OUTPUT;
}

/** Variables `init` writes to `.env`, between {@link ENV_START_MARKER} and {@link ENV_END_MARKER}. */
const ENV_KEYS = ["WEFTER_APP_ID", "WEFTER_APP_NAME", "WEFTER_WEB_DIR"] as const;
const ENV_START_MARKER = "# --- wefter ---";
const ENV_END_MARKER = "# --- end wefter ---";

/** Package name without its `@scope/`. */
function unscopedName(pkgName: string): string {
  return pkgName.replace(/^@[^/]+\//, "");
}

/** Suggested app id from the package name, such as `dev.local.my_app`. */
function deriveAppIdDefault(pkgName: string): string {
  const sanitized = unscopedName(pkgName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "");
  return `dev.local.${sanitized || "app"}`;
}

/** Suggested app name from the package name, such as `My App`. */
function deriveAppNameDefault(pkgName: string): string {
  const words = unscopedName(pkgName)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1));
  return words.length > 0 ? words.join(" ") : "App";
}

/**
 * The project's package manager, from its lockfile; npm when there is none.
 *
 * @throws {Error} When several lockfiles exist.
 */
function detectPackageManager(projectDir: string): PackageManager {
  const found = LOCKFILES.filter(({ file }) => existsSync(join(projectDir, file)));
  if (found.length > 1) {
    throw new Error(
      `Multiple lockfiles found (${found.map((f) => f.file).join(", ")}) — remove all but one so wefter knows which package manager to use.`,
    );
  }
  return found.length === 1 ? found[0].packageManager : "npm";
}

/** Runs `run` with a terminal prompt. Ctrl+C cancels `init` with exit code 130. */
async function withRealPrompt<T>(run: (ask: PromptFn) => Promise<T>): Promise<T> {
  const rl = createInterface({ input: stdin, output: stdout });

  const onSigint = () => {
    stdout.write("\n" + chalk.yellow("✖ Initialization cancelled.") + "\n\n");
    process.exit(130);
  };
  rl.on("SIGINT", onSigint);
  process.on("SIGINT", onSigint);

  stdout.write("\n" + chalk.bold.cyan("🚀 Welcome to Wefter!") + "\n");
  stdout.write(
    chalk.gray("   Let's set up your project. Press ") +
      chalk.bold("Ctrl+C") +
      chalk.gray(" at any prompt to cancel.") +
      "\n\n",
  );

  const lines = rl[Symbol.asyncIterator]();
  const ask: PromptFn = async (question, defaultValue) => {
    const prefix = chalk.cyan(chalk.bold("?"));
    const label = chalk.bold(question);
    const defaultHint = chalk.gray(`(${defaultValue})`);
    const pointer = chalk.cyan("›");
    stdout.write(`${prefix} ${label} ${defaultHint} ${pointer} `);
    const { value, done } = await lines.next();
    if (!rl.terminal) {
      stdout.write("\n");
    }
    const answer = done ? "" : value.trim();
    return answer === "" ? defaultValue : answer;
  };
  try {
    return await run(ask);
  } finally {
    rl.off("SIGINT", onSigint);
    process.off("SIGINT", onSigint);
    rl.close();
  }
}

/** The project's `package.json`. */
function readPackageJson(projectDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(projectDir, "package.json"), "utf-8"));
}

/** Wefter packages already listed in `package.json`. */
function findExistingWefterDeps(pkg: Record<string, unknown>): string[] {
  const deps = (pkg.dependencies as Record<string, string> | undefined) ?? {};
  const devDeps = (pkg.devDependencies as Record<string, string> | undefined) ?? {};
  return ["@wefterjs/core", "@wefterjs/cli", "@wefterjs/devtools"].filter(
    (name) => deps[name] !== undefined || devDeps[name] !== undefined,
  );
}

/** Variables `init` would write that `.env` already defines. */
function findEnvKeyConflicts(projectDir: string): string[] {
  const envPath = join(projectDir, ".env");
  if (!existsSync(envPath)) return [];
  const content = readFileSync(envPath, "utf-8");
  return ENV_KEYS.filter((key) => new RegExp(`^${key}=`, "m").test(content));
}

/** Adds core as a dependency and the CLI + devtools as dev dependencies. */
function updatePackageJson(
  projectDir: string,
  versions: { coreVersion: string; cliVersion: string; devtoolsVersion: string },
): void {
  const pkgPath = join(projectDir, "package.json");
  const pkg = readPackageJson(projectDir);
  pkg.dependencies = {
    ...((pkg.dependencies as Record<string, string> | undefined) ?? {}),
    "@wefterjs/core": versions.coreVersion,
  };
  pkg.devDependencies = {
    ...((pkg.devDependencies as Record<string, string> | undefined) ?? {}),
    "@wefterjs/cli": versions.cliVersion,
    "@wefterjs/devtools": versions.devtoolsVersion,
  };
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
}

/** Appends the Wefter variables to `.env`, creating it if needed. */
function writeEnvBlock(projectDir: string, values: { appId: string; appName: string; webDir: string }): void {
  const envPath = join(projectDir, ".env");
  const block = [
    ENV_START_MARKER,
    `WEFTER_APP_ID=${values.appId}`,
    `WEFTER_APP_NAME=${values.appName}`,
    `WEFTER_WEB_DIR=${values.webDir}`,
    ENV_END_MARKER,
    "",
  ].join("\n");

  if (existsSync(envPath)) {
    const existing = readFileSync(envPath, "utf-8");
    const sep = existing === "" || existing.endsWith("\n") ? "" : "\n";
    writeFileSync(envPath, existing + sep + block);
  } else {
    writeFileSync(envPath, block);
  }
}

/** Whether `.gitignore` content already lists `entry` (with or without its trailing slash). */
function gitignoreLists(content: string, entry: string): boolean {
  const name = entry.replace(/\/$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|\\n)/?${name}/?\\s*(\\n|$)`).test(content);
}

/**
 * Adds `.wefter/` and the build output folder to `.gitignore` if it exists and does not list them yet.
 *
 * @returns The entries added; empty when `.gitignore` was not changed.
 */
function appendGitignore(projectDir: string, outputDir = DEFAULT_BUILD_OUTPUT): string[] {
  const gitignorePath = join(projectDir, ".gitignore");
  if (!existsSync(gitignorePath)) return [];
  const content = readFileSync(gitignorePath, "utf-8");
  const missing = [".wefter/", `${outputDir.replace(/\/$/, "")}/`].filter((entry) => !gitignoreLists(content, entry));
  if (missing.length === 0) return [];
  const sep = content === "" || content.endsWith("\n") ? "" : "\n";
  writeFileSync(gitignorePath, content + sep + missing.join("\n") + "\n");
  return missing;
}

/**
 * Sets up Wefter in `projectDir`.
 *
 * Everything is checked before anything is written: the project must have a `package.json`, no
 * `wefter.config.json`, no Wefter packages and no conflicting `.env` variables. The writes are
 * transactional, so a failure leaves the project as it was.
 *
 * @param versions Versions to add, or one version used for both packages.
 * @param promptFn Replaces the terminal prompt, for tests.
 * @throws {Error} When a precondition fails or the answers are invalid.
 */
export async function init(
  projectDir: string,
  versions: InitVersions | string = {
    coreVersion: CORE_VERSION,
    cliVersion: CLI_VERSION,
    devtoolsVersion: DEVTOOLS_VERSION,
  },
  promptFn?: PromptFn,
): Promise<InitResult> {
  const resolvedVersions: { coreVersion: string; cliVersion: string; devtoolsVersion: string } =
    typeof versions === "string"
      ? { coreVersion: versions, cliVersion: versions, devtoolsVersion: versions }
      : {
          coreVersion: versions.coreVersion ?? CORE_VERSION,
          cliVersion: versions.cliVersion ?? CLI_VERSION,
          devtoolsVersion: versions.devtoolsVersion ?? DEVTOOLS_VERSION,
        };

  const configPath = join(projectDir, "wefter.config.json");
  if (existsSync(configPath)) {
    throw new Error(
      "wefter.config.json already exists — wefter init only sets up a project once. Edit it by hand from here.",
    );
  }

  const packageJsonPath = join(projectDir, "package.json");
  if (!existsSync(packageJsonPath)) {
    throw new Error(
      `No package.json found in ${projectDir} — wefter wraps an existing JS/TS project, it doesn't scaffold one. Run your package manager's init first.`,
    );
  }

  const pkg = readPackageJson(projectDir);
  const existingDeps = findExistingWefterDeps(pkg);
  if (existingDeps.length > 0) {
    throw new Error(
      `${existingDeps.join(", ")} already declared in package.json — update the version manually instead of running init again.`,
    );
  }

  const packageManager = detectPackageManager(projectDir);

  const envConflicts = findEnvKeyConflicts(projectDir);
  if (envConflicts.length > 0) {
    throw new Error(
      `.env already declares ${envConflicts.join(", ")} — remove or rename them before running init, so init doesn't overwrite a value you may have customized.`,
    );
  }

  const pkgName = typeof pkg.name === "string" ? pkg.name : "app";
  const askAnswers = async (ask: PromptFn) => ({
    appId: await ask("App ID (reverse-DNS)", deriveAppIdDefault(pkgName)),
    appName: await ask("App name", deriveAppNameDefault(pkgName)),
    webDir: await ask("Web build output directory", "dist"),
  });
  const { appId, appName, webDir } = promptFn ? await askAnswers(promptFn) : await withRealPrompt(askAnswers);

  const outputDir = buildOutputFor(webDir);
  const candidateConfig = {
    webDir,
    environments: { development: { appId, appName } },
    plugins: [],
    ...(outputDir !== DEFAULT_BUILD_OUTPUT ? { build: { output: outputDir } } : {}),
  };
  const validation = WefterConfigSchema.safeParse(candidateConfig);
  if (!validation.success) {
    throw new Error(`Invalid config: ${validation.error.message}`);
  }

  return runTransactionalSync(
    [configPath, packageJsonPath, join(projectDir, ".env"), join(projectDir, ".gitignore")],
    async () => {
      const { build: buildDefaults, ...written } = validation.data;
      const config =
        outputDir !== DEFAULT_BUILD_OUTPUT ? { ...written, build: { output: buildDefaults.output } } : written;
      writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");

      updatePackageJson(projectDir, resolvedVersions);

      writeEnvBlock(projectDir, { appId, appName, webDir });
      const gitignoreEntries = appendGitignore(projectDir, outputDir);

      return {
        configPath,
        packageManager,
        envWritten: true,
        gitignoreUpdated: gitignoreEntries.length > 0,
        gitignoreEntries,
        appId,
        appName,
        webDir,
      };
    },
  );
}
