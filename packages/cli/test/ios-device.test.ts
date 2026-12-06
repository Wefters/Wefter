import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";

const DEVICECTL_LIST_JSON = JSON.stringify({
  result: {
    devices: [
      {
        identifier: "CORE-WATCH-1",
        deviceProperties: { name: "Sandip Watch", osVersionNumber: "11.0" },
        hardwareProperties: { platform: "watchOS", udid: "WATCH-UDID-1" },
        connectionProperties: { pairingState: "paired", tunnelState: "connected" },
      },
      {
        identifier: "CORE-IPHONE-DISCONNECTED",
        deviceProperties: { name: "iPhone Backup", osVersionNumber: "18.1", developerModeStatus: "enabled" },
        hardwareProperties: { platform: "iOS", udid: "00008110-AAA" },
        connectionProperties: { pairingState: "paired", tunnelState: "disconnected" },
      },
      {
        identifier: "CORE-IPHONE-CONNECTED",
        deviceProperties: { name: "Sandip's iPhone", osVersionNumber: "18.2", developerModeStatus: "enabled" },
        hardwareProperties: { platform: "iOS", udid: "00008130-BBB" },
        connectionProperties: { pairingState: "paired", tunnelState: "connected" },
      },
      {
        identifier: "CORE-IPHONE-UNPAIRED",
        deviceProperties: { name: "Untrusted iPhone", osVersionNumber: "18.2" },
        hardwareProperties: { platform: "iOS", udid: "00008130-CCC" },
        connectionProperties: { pairingState: "unpaired", tunnelState: "disconnected" },
      },
    ],
  },
});

const execFileMock = vi.fn((_cmd: string, args: string[], cb: (err: Error | null, stdout: string) => void) => {
  const jsonIdx = args.indexOf("--json-output");
  if (jsonIdx !== -1 && args[jsonIdx + 1]) {
    writeFileSync(args[jsonIdx + 1]!, DEVICECTL_LIST_JSON);
  }
  cb(null, "");
});
const spawnMock = vi.fn();

vi.mock("node:child_process", () => ({
  execFile: (...args: [string, string[], (err: Error | null, stdout: string) => void]) => execFileMock(...args),
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

function fakeSpawn(exitCode: number) {
  spawnMock.mockImplementationOnce(() => {
    const emitter = new EventEmitter();
    queueMicrotask(() => emitter.emit("exit", exitCode));
    return emitter;
  });
}

afterEach(() => {
  spawnMock.mockReset();
  execFileMock.mockClear();
});

describe("parseDevicectlDevices", () => {
  it("filters to paired iOS devices and sorts connected ones first", async () => {
    const { parseDevicectlDevices } = await import("../src/native/ios-device.js");
    const devices = parseDevicectlDevices(DEVICECTL_LIST_JSON);

    expect(devices).toHaveLength(2);
    expect(devices[0]?.name).toBe("Sandip's iPhone");
    expect(devices[0]?.udid).toBe("00008130-BBB");
    expect(devices[1]?.name).toBe("iPhone Backup");
  });
});

describe("findPhysicalIosDevice", () => {
  it("matches by name, hardware UDID, or CoreDevice identifier", async () => {
    const { parseDevicectlDevices, findPhysicalIosDevice } = await import("../src/native/ios-device.js");
    const devices = parseDevicectlDevices(DEVICECTL_LIST_JSON);

    expect(findPhysicalIosDevice(devices, "Sandip's iPhone")?.id).toBe("CORE-IPHONE-CONNECTED");
    expect(findPhysicalIosDevice(devices, "00008110-AAA")?.name).toBe("iPhone Backup");
    expect(findPhysicalIosDevice(devices, "CORE-IPHONE-CONNECTED")?.udid).toBe("00008130-BBB");
    expect(findPhysicalIosDevice(devices, "Missing")).toBeNull();
  });
});

describe("resolvePhysicalIosDevice", () => {
  it("resolves a requested device by name or throws when not found", async () => {
    const { resolvePhysicalIosDevice } = await import("../src/native/ios-device.js");

    const found = await resolvePhysicalIosDevice("Sandip's iPhone");
    expect(found.udid).toBe("00008130-BBB");

    await expect(resolvePhysicalIosDevice("Nonexistent")).rejects.toThrow(/No paired physical iOS device/);
  });
});

describe("install, launch, and restart on physical device", () => {
  it("invokes xcrun devicectl for install, launch, and terminate+launch", async () => {
    const { installIosDeviceApp, launchIosDeviceApp, restartIosDeviceApp } =
      await import("../src/native/ios-device.js");

    fakeSpawn(0);
    await installIosDeviceApp("/tmp/WefterBridge.app", "CORE-IPHONE-CONNECTED");
    expect(spawnMock).toHaveBeenLastCalledWith(
      "xcrun",
      ["devicectl", "device", "install", "app", "--device", "CORE-IPHONE-CONNECTED", "/tmp/WefterBridge.app"],
      expect.any(Object),
    );

    fakeSpawn(0);
    await launchIosDeviceApp("dev.sandip.wefter.demo", "CORE-IPHONE-CONNECTED");
    expect(spawnMock).toHaveBeenLastCalledWith(
      "xcrun",
      ["devicectl", "device", "process", "launch", "--device", "CORE-IPHONE-CONNECTED", "dev.sandip.wefter.demo"],
      expect.any(Object),
    );

    fakeSpawn(0);
    await restartIosDeviceApp("dev.sandip.wefter.demo", "CORE-IPHONE-CONNECTED");
    expect(spawnMock).toHaveBeenLastCalledWith(
      "xcrun",
      [
        "devicectl",
        "device",
        "process",
        "launch",
        "--terminate-existing",
        "--device",
        "CORE-IPHONE-CONNECTED",
        "dev.sandip.wefter.demo",
      ],
      expect.any(Object),
    );
  });
});
