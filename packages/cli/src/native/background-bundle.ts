/**
 * Bundles the app's background script ("background.entry" in `wefter.config.json`) into one file the native
 * job runner loads while the app is closed.
 *
 * The script has no page, so the bundle hides the page's globals from it: `typeof window` is `"undefined"` on
 * both platforms, and a library that needs the DOM fails the same way on both.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "dotenv";
import type { WefterConfig } from "../config/wefter-config-schema.js";

/** Name of the bundled script in both native projects. */
export const BACKGROUND_BUNDLE_FILE = "wefter-background.js";

/** Bridge name of the plugin that runs the script. */
export const BACKGROUND_PLUGIN = "background";

/** The import the app's script is loaded with. */
const ENTRY_NAME = "wefter:background-entry";

/** Page globals a background script must not see. */
const HIDDEN_GLOBALS = [
  "window",
  "document",
  "location",
  "navigator",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "XMLHttpRequest",
  "WebSocket",
];

/**
 * The `import.meta.env` values of a production build: the `VITE_` variables from the project's `.env` files and
 * the environment, as Vite gives them to the web app.
 */
function importMetaEnv(projectDir: string): Record<string, string | boolean> {
  const values: Record<string, string> = {};
  for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    const path = join(projectDir, file);
    if (existsSync(path)) Object.assign(values, parse(readFileSync(path)));
  }
  Object.assign(values, process.env);
  const visible = Object.fromEntries(Object.entries(values).filter(([name]) => name.startsWith("VITE_")));
  return { ...visible, MODE: "production", PROD: true, DEV: false, SSR: false, BASE_URL: "/" };
}

/** The folder of `@wefterjs/core` the app uses, so linked plugins don't bring their own copy. */
function coreEntry(projectDir: string): string | undefined {
  const dir = join(projectDir, "node_modules/@wefterjs/core");
  const packageJson = join(dir, "package.json");
  if (!existsSync(packageJson)) return undefined;
  const main = (JSON.parse(readFileSync(packageJson, "utf-8")) as { main?: string }).main ?? "dist/index.js";
  return join(dir, main);
}

/** An esbuild failure as one error listing each problem with its file and line; other errors stay as they are. */
function withLocations(error: unknown): unknown {
  const errors = (error as { errors?: Array<{ text: string; location?: { file: string; line: number } | null }> })
    .errors;
  if (!errors?.length) return error;
  return new Error(
    `The background script doesn't compile:\n` +
      errors.map((e) => `  - ${e.location ? `${e.location.file}:${e.location.line}: ` : ""}${e.text}`).join("\n"),
  );
}

/**
 * Bundles the background script into `outFile`s, or removes them when the config names no script.
 *
 * @param plugins Bridge names of the installed plugins.
 * @returns Warnings that don't stop the sync.
 * @throws {Error} When the script is missing or doesn't compile, or the background plugin isn't installed.
 */
export async function bundleBackgroundScript(
  projectDir: string,
  config: WefterConfig,
  plugins: string[],
  outFiles: string[],
): Promise<string[]> {
  for (const file of outFiles) rmSync(file, { force: true });
  const entry = config.background?.entry;
  if (entry === undefined) return [];

  const entryPath = resolve(projectDir, entry);
  if (!existsSync(entryPath)) {
    throw new Error(`wefter.config.json's "background.entry" points to ${entry}, which doesn't exist.`);
  }
  if (!plugins.includes(BACKGROUND_PLUGIN)) {
    throw new Error(
      `wefter.config.json sets "background.entry", but nothing runs it: add the @wefterjs/background plugin with ` +
        `\`wefter add @wefterjs/background\`, or remove "background".`,
    );
  }

  // Loaded only here, so projects without background work never start esbuild.
  const { build } = await import("esbuild");
  const env = importMetaEnv(projectDir);
  const core = coreEntry(projectDir);
  let result;
  try {
    result = await build({
      stdin: {
        contents:
          `import "@wefterjs/background/runtime";\n` +
          `import "${ENTRY_NAME}";\n` +
          `import "@wefterjs/background/ready";\n`,
        resolveDir: projectDir,
        sourcefile: "wefter-background-entry.js",
      },
      plugins: [
        {
          // The script only registers tasks, so an app marked as free of side effects would lose it.
          name: "wefter-background-entry",
          setup: ({ onResolve }) =>
            onResolve({ filter: new RegExp(`^${ENTRY_NAME}$`) }, () => ({ path: entryPath, sideEffects: true })),
        },
      ],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: ["es2020", "safari16"],
      minify: true,
      keepNames: true,
      logLevel: "silent",
      ...(core ? { alias: { "@wefterjs/core": core } } : {}),
      define: {
        "process.env.NODE_ENV": '"production"',
        "import.meta.hot": "undefined",
        "import.meta.env": JSON.stringify(env),
      },
      // An error while the script loads is reported to the native runner, which can't see it otherwise.
      banner: { js: `(function(${HIDDEN_GLOBALS.join(",")}){try{` },
      footer: {
        js:
          `}catch(e){globalThis.__wefterHost.post(JSON.stringify({type:"crash",message:String(e&&e.message||e)}))}` +
          `}).call(globalThis);`,
      },
    });
  } catch (error) {
    throw withLocations(error);
  }

  const code = result.outputFiles[0].text;
  for (const file of outFiles) writeFileSync(file, code, "utf-8");
  return result.warnings.map((w) => `Background script: ${w.text}`);
}
