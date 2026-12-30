import { describe, expect, it } from "vitest";
import { OFFICIAL_BRIDGE_NAMES, bridgeNameWarning } from "../src/bridge-names.js";

describe("bridgeNameWarning", () => {
  it("warns when a third-party plugin uses an official bridge name", () => {
    for (const name of ["background", "notifications", "push-notification", "storage"]) {
      expect(OFFICIAL_BRIDGE_NAMES.has(name)).toBe(true);
      expect(bridgeNameWarning(name, `acme-${name}`)).toContain("official @wefterjs plugin");
      expect(bridgeNameWarning(name, `@wefterjs/${name}`)).toBeNull();
    }
  });
});
