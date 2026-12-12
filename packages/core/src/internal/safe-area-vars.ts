/**
 * Keeps `--wefter-safe-area-top`, `-right`, `-bottom` and `-left` on `<body>` set to the native insets, in
 * CSS pixels, so apps can pad with `var(--wefter-safe-area-top)`. On iOS the web view hides the safe area
 * from WebKit, so `env(safe-area-inset-*)` is always 0 there. The variables go on `<body>`, which the
 * shell's own script never rewrites, and `<html>` keeps whatever the shell sets. Runs once, on import, and
 * only inside the app.
 */
import { isNativeBridgeAvailable } from "./native-bridge.js";
import { getSafeArea, onSafeAreaChange, type SafeArea } from "./system-ui.js";

const SIDES = ["top", "right", "bottom", "left"] as const;

function apply(area: SafeArea): void {
    const body = document.body;
    if (!body) return;
    for (const side of SIDES) body.style.setProperty(`--wefter-safe-area-${side}`, `${area[side]}px`);
}

function install(): void {
    getSafeArea()
        .then(apply)
        .catch((error) => console.error("[wefter] Could not read the safe area:", error));
    onSafeAreaChange(apply);
}

if (typeof document !== "undefined" && isNativeBridgeAvailable()) {
    if (document.body) install();
    else document.addEventListener("DOMContentLoaded", install, { once: true });
}