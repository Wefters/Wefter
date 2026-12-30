import { describe, expect, it } from "vitest";
import { deprecatedApiWarnings } from "../src/deprecated-apis.js";

describe("deprecatedApiWarnings", () => {
  it("warns about deprecated base class members a plugin calls", () => {
    const warnings = deprecatedApiWarnings({
      android: 'requestPermission(appActivity, "android.permission.CAMERA") { granted -> }',
    });
    expect(warnings).toEqual([
      "android/ uses WefterPlugin.requestPermission(activity, permission, onResult), which is deprecated and will " +
        "be removed in a future major version of Wefter. Use requestPermissions(listOf(permission)) { states -> … } instead.",
    ]);
    expect(deprecatedApiWarnings({ android: "dispatcher.requestPermission(a, p) { }" })[0]).toContain(
      "BridgeDispatcher.requestPermission",
    );
  });

  it("ignores the current API, the plugin's own function of that name and other platforms", () => {
    expect(deprecatedApiWarnings({ android: "requestPermissions(listOf(p)) { }" })).toEqual([]);
    expect(deprecatedApiWarnings({ android: "private fun requestPermission(p: String) {}" })).toEqual([]);
    expect(deprecatedApiWarnings({ ios: "requestPermission(" })).toEqual([]);
  });
});
