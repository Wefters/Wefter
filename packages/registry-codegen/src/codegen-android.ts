import type { DiscoveredPlugin } from "./scan-plugins.js";
import type { ExtractedHook, ExtractedMethod } from "./extract-wefter-plugin.js";
import { ANDROID_APP_HOOKS, type AndroidAppHook } from "./lifecycle-hooks.js";

/** The methods and hooks found in one plugin's native source. */
export interface PluginExtraction {
  methods: ExtractedMethod[];
  hooks: ExtractedHook[];
  /** App lifecycle hooks in the plugin's companion object, called from `WefterApplication`. */
  appHooks?: AndroidAppHook[];
  /**
   * Whether the plugin class extends `WefterPlugin`. One without methods is then still created with
   * `(context, dispatcher)` and registered, like a plugin with methods; otherwise it is registered as a
   * `NativeModule` made with no arguments.
   */
  extendsWefterPlugin?: boolean;
}

/** Each app lifecycle hook's `GeneratedRegistry` function: its parameters and the arguments it passes on. */
const APP_HOOK_SIGNATURES: Record<AndroidAppHook, { parameters: string; arguments: string }> = {
  onApplicationCreate: { parameters: "app: Application", arguments: "app" },
  onTrimMemory: { parameters: "app: Application, level: Int", arguments: "app, level" },
  onConfigurationChanged: { parameters: "app: Application, newConfig: Configuration", arguments: "app, newConfig" },
};

/**
 * Kotlin source for the `GeneratedRegistry` functions `WefterApplication` calls, one per app lifecycle hook.
 * Each calls the hook on every plugin that declares it, in plugin order, through `runPluginHook` (written
 * into the same file, so an ejected project without the newer template still compiles), so a hook that
 * throws is logged and doesn't stop the next plugin's.
 */
function generateAppHookFunctions(plugins: DiscoveredPlugin[], extraction: Map<string, PluginExtraction>): string {
  // TypeScript writing Kotlin inside template strings. Every escaped quote in here was paid for in blood.
  // Count the damn backslashes before you change anything.
  return ANDROID_APP_HOOKS.map((hook) => {
    const { parameters, arguments: args } = APP_HOOK_SIGNATURES[hook];
    const calls = plugins
      .filter((p) => extraction.get(p.manifest.name)?.appHooks?.includes(hook))
      .map((p) => {
        const name = p.manifest.name;
        return `        runPluginHook("${name}", "${hook}") { ${classNameFor(name)}.${hook}(${args}) }`;
      });
    const suppress = calls.length === 0 ? `    @Suppress("UNUSED_PARAMETER")\n` : "";
    return `${suppress}    fun ${hook}(${parameters}) {\n${calls.join("\n")}\n    }`;
  }).join("\n\n");
}

/**
 * The native class name a plugin must use: its name in PascalCase plus `Plugin`.
 *
 * @example classNameFor("secure-storage") // "SecureStoragePlugin"
 */
export function classNameFor(pluginName: string): string {
  const pascal = pluginName
    .split(/[-_]+/)
    .flatMap((part) => part.split(/(?=[A-Z])/))
    .filter(Boolean)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join("");
  return `${pascal}Plugin`;
}

/**
 * Kotlin source for what `BackgroundBridge` needs to call plugins with no screen: each plugin's
 * `backgroundMethods`, and a function creating the plugin with the application context.
 */
function generateBackgroundSection(plugins: DiscoveredPlugin[], extraction: Map<string, PluginExtraction>): string {
  const background = plugins.filter(
    (p) => (p.manifest.backgroundMethods ?? []).length > 0 && extraction.has(p.manifest.name),
  );
  const methods = background.map((p) => {
    const names = p.manifest.backgroundMethods.map((m) => `"${m}"`).join(", ");
    return `        "${p.manifest.name}" to setOf(${names}),`;
  });
  const cases = background.map((p) => {
    const className = classNameFor(p.manifest.name);
    return `            "${p.manifest.name}" -> ${className}Dispatch(${className}(context, dispatcher))`;
  });
  const suppress = cases.length === 0 ? `    @Suppress("UNUSED_PARAMETER")\n` : "";
  return `    /** The plugin methods that work with no screen ("backgroundMethods" in plugin.json), by plugin. */
    val backgroundMethods: Map<String, Set<String>> = mapOf(${methods.length === 0 ? "" : `\n${methods.join("\n")}\n    `})

    /** Creates a plugin for calls made with no screen, or \`null\` when it has no background methods. */
${suppress}    fun createBackgroundModule(name: String, context: Context, dispatcher: BridgeDispatcher): NativeModule? =
        when (name) {
${[...cases, `            else -> null`].join("\n")}
        }`;
}

/** Lower-cases the first character, for variable names. */
function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** Kotlin source for a `NativeModule` that routes each method name to the plugin's function. */
function generateMethodDispatch(className: string, methods: ExtractedMethod[]): string {
  const cases = methods.map((m) => `            "${m.name}" -> plugin.${m.name}(payload, callback)`).join("\n");
  return [
    `class ${className}Dispatch(private val plugin: ${className}) : NativeModule {`,
    `    override fun invoke(method: String, payload: JSONObject, callback: (Result<Any>) -> Unit) {`,
    `        when (method) {`,
    cases,
    `            else -> callback(Result.failure(WefterError("UNKNOWN_METHOD", "No such method: $method")))`,
    `        }`,
    `    }`,
    `}`,
  ].join("\n");
}

/**
 * Generates `GeneratedRegistry.kt`, which creates every plugin, registers it with the bridge
 * dispatcher and subscribes its lifecycle hooks. `registerAll` returns the plugins, so the app's screen can
 * tell them about its lifecycle. The app lifecycle functions (`onApplicationCreate`, `onTrimMemory`,
 * `onConfigurationChanged`) call the plugins' companion object hooks for `WefterApplication`.
 *
 * @param plugins The plugins to register.
 * @param packageName The Kotlin package of the app.
 * @param extraction Methods and hooks found in each plugin's source, by plugin name. A plugin without
 * methods that doesn't extend `WefterPlugin` is registered directly, as a `NativeModule`.
 */
export function generateRegistryKotlin(
  plugins: DiscoveredPlugin[],
  packageName: string,
  extraction: Map<string, PluginExtraction> = new Map(),
): string {
  const dispatchClasses: string[] = [];
  const registrationLines: string[] = [];
  const pluginVars: string[] = [];

  for (const plugin of plugins) {
    const name = plugin.manifest.name;
    const className = classNameFor(name);
    const ext = extraction.get(name) ?? { methods: [], hooks: [] };

    if (ext.methods.length === 0 && !ext.extendsWefterPlugin) {
      registrationLines.push(`        dispatcher.register("${name}", ${className}())`);
      continue;
    }

    dispatchClasses.push(generateMethodDispatch(className, ext.methods));

    const varName = lowerFirst(className);
    registrationLines.push(`        val ${varName} = ${className}(context, dispatcher)`);
    registrationLines.push(`        dispatcher.register("${name}", ${className}Dispatch(${varName}))`);
    registrationLines.push(`        WefterBridge.register("${name}", ${varName})`);
    pluginVars.push(varName);
    for (const hook of ext.hooks) {
      registrationLines.push(
        `        dispatcher.subscribeHook("${hook.hookName}") { ${varName}.${hook.methodName}() }`,
      );
    }
  }

  const suppressAnnotation = registrationLines.length === 0 ? `    @Suppress("UNUSED_PARAMETER")\n` : "";
  const dispatchSection = dispatchClasses.length > 0 ? `${dispatchClasses.join("\n\n")}\n\n` : "";

  return `
// AUTO-GENERATED by wefter sync — do not edit by hand
package ${packageName}

import android.app.Application
import android.content.Context
import android.content.res.Configuration
import android.util.Log
import org.json.JSONObject

${dispatchSection}object GeneratedRegistry {
${suppressAnnotation}    fun registerAll(context: Context, dispatcher: BridgeDispatcher): List<WefterPlugin> {
${registrationLines.join("\n")}
        return listOf(${pluginVars.join(", ")})
    }

${generateAppHookFunctions(plugins, extraction)}

${generateBackgroundSection(plugins, extraction)}

    /** Runs one plugin's app lifecycle hook; an exception it throws is logged with the plugin's name. */
    @Suppress("unused")
    private inline fun runPluginHook(plugin: String, hook: String, block: () -> Unit) {
        try {
            block()
        } catch (e: Exception) {
            Log.e("Wefter", "Plugin \\"$plugin\\" failed in $hook", e)
        }
    }
}
`.trim();
}
