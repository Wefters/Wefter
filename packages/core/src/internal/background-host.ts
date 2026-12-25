/**
 * The host of a background script: code that runs while the app is closed, with no page and so no
 * `window.AndroidBridge` or WebKit message handler. `@wefterjs/background` installs it before the script
 * runs, and bridge calls then go through it.
 */

/** Where the script runs, and how it calls native plugins. */
export interface BackgroundHost {
  platform: "android" | "ios";
  environment: string;
  /** Calls a plugin method. Rejects with an object that has a `code` and a `message`. */
  invoke(plugin: string, method: string, payload: unknown): Promise<unknown>;
}

/** Global key of the host, shared by every bundled copy of core. */
const BACKGROUND_HOST_KEY = Symbol.for("wefter.background.host.v1");

/** The background host, or `undefined` in a page. */
export function getBackgroundHost(): BackgroundHost | undefined {
  return (globalThis as unknown as Record<symbol, BackgroundHost | undefined>)[BACKGROUND_HOST_KEY];
}
