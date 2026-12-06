/** Finds, installs and launches on physical iOS devices with `xcrun devicectl`. */

import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import chalk from "chalk";
import { runProcess } from "../process/run-process.js";
import logger from "../utils/logger.js";
import { diagnoseDevicectl } from "./ios-diagnostics.js";

/** A physical iOS device as reported by `xcrun devicectl list devices --json-output`. */
export interface PhysicalIosDevice {
  /** CoreDevice identifier passed to `xcrun devicectl --device`. */
  id: string;
  /** Hardware UDID passed to `xcodebuild -destination platform=iOS,id=<udid>`. */
  udid: string;
  name: string;
  osVersion?: string;
  pairingState?: string;
  tunnelState?: string;
  developerModeStatus?: string;
}

interface DevicectlRawDevice {
  identifier?: string;
  deviceProperties?: {
    name?: string;
    osVersionNumber?: string;
    developerModeStatus?: string;
  };
  hardwareProperties?: {
    platform?: string;
    udid?: string;
  };
  connectionProperties?: {
    pairingState?: string;
    tunnelState?: string;
  };
}

interface DevicectlListOutput {
  result?: {
    devices?: DevicectlRawDevice[];
  };
}

/** Parses `xcrun devicectl list devices --json-output` into paired physical iOS devices. */
export function parseDevicectlDevices(json: string): PhysicalIosDevice[] {
  const parsed = JSON.parse(json) as DevicectlListOutput;
  const rawDevices = parsed.result?.devices ?? [];
  const devices: PhysicalIosDevice[] = [];

  for (const raw of rawDevices) {
    if (raw.hardwareProperties?.platform !== "iOS") continue;
    const id = raw.identifier;
    if (!id) continue;
    const pairingState = raw.connectionProperties?.pairingState;
    if (pairingState && pairingState !== "paired") continue;

    const udid = raw.hardwareProperties?.udid ?? id;
    devices.push({
      id,
      udid,
      name: raw.deviceProperties?.name ?? udid,
      osVersion: raw.deviceProperties?.osVersionNumber,
      pairingState,
      tunnelState: raw.connectionProperties?.tunnelState,
      developerModeStatus: raw.deviceProperties?.developerModeStatus,
    });
  }

  return devices.sort((a, b) => {
    const aConnected = Number(a.tunnelState === "connected");
    const bConnected = Number(b.tunnelState === "connected");
    return bConnected - aConnected;
  });
}

/** Matches a physical iOS device by name, UDID, or CoreDevice identifier. */
export function findPhysicalIosDevice(devices: PhysicalIosDevice[], nameOrUdid: string): PhysicalIosDevice | null {
  return devices.find((d) => d.udid === nameOrUdid || d.id === nameOrUdid || d.name === nameOrUdid) ?? null;
}

/** Runs `xcrun devicectl list devices --json-output <tmp>` and returns the raw JSON. */
function listPhysicalDevicesJson(): Promise<string> {
  const tempDir = mkdtempSync(join(tmpdir(), "wefter-devicectl-"));
  const jsonPath = join(tempDir, "devices.json");

  return new Promise<string>((resolve, reject) => {
    execFile("xcrun", ["devicectl", "list", "devices", "--json-output", jsonPath], (error) => {
      try {
        if (error) {
          reject(error);
          return;
        }
        resolve(readFileSync(jsonPath, "utf-8"));
      } catch (readErr) {
        reject(readErr);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
}

function describePhysicalDevice(device: PhysicalIosDevice): string {
  return device.osVersion ? `${device.name} (iOS ${device.osVersion})` : device.name;
}

async function promptForPhysicalDevice(devices: PhysicalIosDevice[]): Promise<PhysicalIosDevice> {
  logger.warn("Multiple physical iOS devices found — pick the one to install on:");
  for (const [i, device] of devices.entries()) {
    logger.segmentColor([
      { text: `  ${i + 1}) `, bold: true },
      { text: describePhysicalDevice(device), color: "cyan", bold: true },
      { text: `  ${device.udid}`, color: "gray" },
    ]);
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(chalk.bold("Device to use [1]: "))).trim();
    if (answer === "") return devices[0]!;

    const index = Number.parseInt(answer, 10);
    if (Number.isInteger(index) && index >= 1 && index <= devices.length) {
      return devices[index - 1]!;
    }

    const byId = findPhysicalIosDevice(devices, answer);
    if (byId) return byId;
    throw new Error(`Invalid device selection "${answer}".`);
  } finally {
    rl.close();
  }
}

/** Lists all paired physical iOS devices known to `xcrun devicectl`. */
export async function listPhysicalIosDevices(): Promise<PhysicalIosDevice[]> {
  const json = await listPhysicalDevicesJson();
  return parseDevicectlDevices(json);
}

/**
 * Resolves the physical iOS device to run on.
 *
 * @throws {Error} When no paired iOS device is found or the requested device does not match.
 */
export async function resolvePhysicalIosDevice(requested?: string | boolean): Promise<PhysicalIosDevice> {
  const devices = await listPhysicalIosDevices();

  if (typeof requested === "string") {
    const match = findPhysicalIosDevice(devices, requested);
    if (!match) {
      const available = devices.map((d) => `${d.name} (${d.udid})`).join(", ");
      throw new Error(
        `No paired physical iOS device found matching "${requested}".` +
          (available ? ` Available devices: ${available}` : " Connect your iPhone via USB and trust this computer."),
      );
    }
    return match;
  }

  if (devices.length === 0) {
    throw new Error(
      "No paired physical iOS device found. Connect your iPhone via USB, unlock it, tap 'Trust This Computer', and enable Developer Mode.",
    );
  }

  if (devices.length === 1 || !process.stdin.isTTY) {
    return devices[0]!;
  }

  return promptForPhysicalDevice(devices);
}

function runDevicectl(args: string[]): Promise<void> {
  return runProcess("xcrun", ["devicectl", ...args], {
    tool: "Device",
    diagnose: diagnoseDevicectl,
  }).then(() => undefined);
}

/** Installs or updates the `.app` bundle on a physical iOS device. */
export async function installIosDeviceApp(appPath: string, deviceId: string): Promise<void> {
  await runDevicectl(["device", "install", "app", "--device", deviceId, appPath]);
}

/** Launches the app on a physical iOS device. */
export async function launchIosDeviceApp(bundleId: string, deviceId: string): Promise<void> {
  await runDevicectl(["device", "process", "launch", "--device", deviceId, bundleId]);
}

/** Terminates any running instance of the app and launches it again on a physical iOS device. */
export async function restartIosDeviceApp(bundleId: string, deviceId: string): Promise<void> {
  await runDevicectl(["device", "process", "launch", "--terminate-existing", "--device", deviceId, bundleId]);
}
