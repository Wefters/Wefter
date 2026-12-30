import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { PluginManifestSchema, type DiscoveredPlugin } from "@wefterjs/registry-codegen";
import { bundleBackgroundScript } from "../src/native/background-bundle.js";
import { WefterConfigSchema, type WefterConfig } from "../src/config/wefter-config-schema.js";

let projectDir: string;
let outFile: string;

function write(path: string, content: string): void {
  mkdirSync(dirname(join(projectDir, path)), { recursive: true });
  writeFileSync(join(projectDir, path), content);
}

function config(entry?: string): WefterConfig {
  return WefterConfigSchema.parse({
    appId: "com.example.app",
    appName: "Example",
    webDir: "dist",
    ...(entry === undefined ? {} : { background: { entry } }),
  });
}

function runnerPlugin(name = "acme-bg", pkg = "acme-bg"): DiscoveredPlugin {
  return {
    packageDir: join(projectDir, "node_modules", pkg),
    manifest: PluginManifestSchema.parse({
      name,
      manifestVersion: 6,
      backgroundRunner: { runtime: `${pkg}/runtime`, ready: `${pkg}/ready` },
    }),
  };
}

/** Runs the bundle as the native runner does, with `window` present outside it, and returns what it reported. */
function run(): { seen: Record<string, unknown>; posted: unknown[] } {
  const seen: Record<string, unknown> = {};
  const posted: unknown[] = [];
  const host = { post: (message: string) => posted.push(JSON.parse(message)) };
  runInNewContext(readFileSync(outFile, "utf-8"), { seen, __wefterHost: host, window: {}, document: {} });
  return { seen, posted };
}

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "wefter-background-"));
  outFile = join(projectDir, "out.js");
  write("package.json", JSON.stringify({ name: "app", type: "module", sideEffects: false }));
  const exports = { "./runtime": "./runtime.js", "./ready": "./ready.js" };
  write("node_modules/acme-bg/package.json", JSON.stringify({ type: "module", exports }));
  write("node_modules/acme-bg/runtime.js", "seen.order = ['runtime'];");
  write("node_modules/acme-bg/ready.js", "seen.order.push('ready');");
});
afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
});

const bundle = (entry?: string, plugins: DiscoveredPlugin[] = [runnerPlugin()]) =>
  bundleBackgroundScript(projectDir, config(entry), plugins, [outFile]);

describe("bundleBackgroundScript", () => {
  it("loads the script between the runtime and ready, even in an app without side effects", async () => {
    write("src/background.ts", "seen.order.push('script' as string); seen.window = typeof window;");
    expect(await bundle("src/background.ts")).toEqual([]);
    expect(run().seen).toEqual({ order: ["runtime", "script", "ready"], window: "undefined" });
  });

  it("gives the script the VITE_ variables and no others", async () => {
    write(".env", "VITE_API=https://api.example.com\nSECRET_KEY=hidden-value\n");
    write("src/background.ts", "seen.env = import.meta.env;");
    await bundle("src/background.ts");
    expect(run().seen.env).toMatchObject({ VITE_API: "https://api.example.com", PROD: true, MODE: "production" });
    expect(readFileSync(outFile, "utf-8")).not.toContain("hidden-value");
  });

  it("reports an error thrown while the script loads", async () => {
    write("src/background.ts", "throw new Error('broken');");
    await bundle("src/background.ts");
    expect(run().posted).toEqual([{ type: "crash", message: "broken" }]);
  });

  it("removes an old bundle when the config names no script", async () => {
    writeFileSync(outFile, "old");
    expect(await bundle()).toEqual([]);
    expect(existsSync(outFile)).toBe(false);
  });

  it("explains a missing script, a missing runner, multiple runners, and a script that doesn't compile", async () => {
    await expect(bundle("src/nope.ts")).rejects.toThrow("points to src/nope.ts, which doesn't exist");
    write("src/background.ts", "import './gone';");
    await expect(bundle("src/background.ts", [])).rejects.toThrow('declares "backgroundRunner"');
    await expect(bundle("src/background.ts", [runnerPlugin("bg-one"), runnerPlugin("bg-two")])).rejects.toThrow(
      'Multiple plugins declare "backgroundRunner"',
    );
    await expect(bundle("src/background.ts")).rejects.toThrow(/doesn't compile:\n.*background\.ts:1: .*gone/);
  });
});
