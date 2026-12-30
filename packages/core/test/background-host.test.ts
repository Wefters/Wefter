// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getPlatformInfo, invokeNative, isNativeBridgeAvailable } from "../src/index.js";

const KEY = Symbol.for("wefter.background.host.v1");
const globals = globalThis as unknown as Record<symbol, unknown>;

/** Installs a host whose calls are answered by `invoke`. */
function install(invoke: (...args: unknown[]) => Promise<unknown>) {
  globals[KEY] = { platform: "ios", environment: "production", invoke };
}

afterEach(() => {
  delete globals[KEY];
});

describe("in a background script, with no window", () => {
  it("sends calls through the host", async () => {
    const invoke = vi.fn().mockResolvedValue({ value: "1" });
    install(invoke);

    await expect(invokeNative("storage", "get", { key: "a" })).resolves.toEqual({ value: "1" });
    expect(invoke).toHaveBeenCalledWith("storage", "get", { key: "a" });
  });

  it("rejects with the host's error code", async () => {
    install(() => Promise.reject({ code: "NOT_AVAILABLE_IN_BACKGROUND", message: "no screen" }));

    await expect(invokeNative("dialog", "alert")).rejects.toMatchObject({
      name: "WefterBridgeError",
      code: "NOT_AVAILABLE_IN_BACKGROUND",
      message: "no screen",
    });
  });

  it("times out like a call from a page", async () => {
    install(() => new Promise(() => {}));

    await expect(invokeNative("storage", "get", {}, { timeoutMs: 5 })).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("reports the host's platform and environment", () => {
    install(vi.fn());

    expect(isNativeBridgeAvailable()).toBe(true);
    expect(getPlatformInfo()).toMatchObject({ platform: "ios", environment: "production" });
  });

  it("rejects with NO_BRIDGE when there is neither a host nor a page", async () => {
    expect(isNativeBridgeAvailable()).toBe(false);
    await expect(invokeNative("storage", "get")).rejects.toMatchObject({ code: "NO_BRIDGE" });
  });
});
