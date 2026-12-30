import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

vi.mock("../src/hooks/run-hook.js", () => ({ runHook: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../src/native/adb-device.js", () => ({
  resolveAdbDevice: vi.fn().mockResolvedValue({ serial: "emulator-5554", state: "device", model: "Pixel_8" }),
  reverseAdbPort: vi.fn().mockResolvedValue(true),
}));
vi.mock("../src/native/android-run.js", () => ({
  installAndroidApp: vi.fn().mockResolvedValue(undefined),
  launchAndroidApp: vi.fn().mockResolvedValue(undefined),
  restartAndroidApp: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../src/native/ios-run.js", () => ({
  resolveSimulator: vi.fn().mockResolvedValue({ udid: "SIM-1", name: "iPhone 17", state: "Booted" }),
  bootSimulator: vi.fn().mockResolvedValue(true),
  installIosApp: vi.fn().mockResolvedValue(undefined),
  launchIosApp: vi.fn().mockResolvedValue(undefined),
  restartIosApp: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../src/native/check-info-plist-permissions.js", () => ({
  checkInfoPlistPermissionKeys: () => ({ passed: true, issues: [] }),
}));

const buildAndroidMock = vi.fn();
const buildIosMock = vi.fn();
vi.mock("../src/native/android-builder.js", () => ({
  buildAndroid: (...args: unknown[]) => buildAndroidMock(...args),
}));
vi.mock("../src/native/ios-builder.js", () => ({ buildIos: (...args: unknown[]) => buildIosMock(...args) }));

const { run, runIos } = await import("../src/commands/run.js");
const { androidBuildGradlePath, iosBuildConfigPath } = await import("../src/config/project-paths.js");
const { writeSyncMarker } = await import("../src/plugins/sync-freshness.js");
const { configureUi, setTerminalStreams } = await import("../src/ui/terminal.js");

const DEV_URL = "http://localhost:5173";
const GRADLE = `buildConfigField("String", "DEV_SERVER_URL", "\\"${DEV_URL}\\"") // overridden per-run by the CLI\n`;
const SWIFT = `static let devServerURL = "${DEV_URL}" // WEFTER overridden per-run by the CLI\n`;

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__/test-project");
let projectDir: string;

function writeNative(path: string, contents: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "wefter-run-after-watch-"));
  cpSync(join(fixtureDir, "plugins"), join(projectDir, "plugins"), { recursive: true });
  cpSync(join(fixtureDir, "wefter.config.json"), join(projectDir, "wefter.config.json"));
  writeSyncMarker(projectDir);
  setTerminalStreams({ out: () => {}, err: () => {}, columns: () => 120 });
  configureUi({ debug: false, interactive: false, unicode: true });
});

afterEach(() => {
  setTerminalStreams(null);
  rmSync(projectDir, { recursive: true, force: true });
});

it("run android without --watch ignores the address an earlier --watch run left, also on rebuild", async () => {
  const path = writeNative(androidBuildGradlePath(projectDir), GRADLE);
  const built: string[] = [];
  buildAndroidMock.mockImplementation(async () => {
    built.push(readFileSync(path, "utf-8"));
    return { apkPath: "/out/app.apk" };
  });

  const session = await run(projectDir, { watch: false, env: "development" });
  await session.rebuild();

  expect(built).toHaveLength(2);
  for (const contents of built) expect(contents).not.toContain(DEV_URL);
});

it("run ios without --watch ignores the address an earlier --watch run left, also on rebuild", async () => {
  const path = writeNative(iosBuildConfigPath(projectDir), SWIFT);
  const built: string[] = [];
  buildIosMock.mockImplementation(async () => {
    built.push(readFileSync(path, "utf-8"));
    return { appPath: "/out/App.app" };
  });

  const session = await runIos(projectDir, { watch: false, env: "development" });
  await session.rebuild();

  expect(built).toHaveLength(2);
  for (const contents of built) expect(contents).not.toContain(DEV_URL);
});
