package dev.wefter.bridge

import android.content.Context
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * Calls plugin methods with no screen, for native code that runs while the app is closed (background jobs,
 * pushes) and for plugins that use another plugin.
 *
 * Only the methods a plugin lists in `backgroundMethods` in its `plugin.json` can be called. The plugin is
 * created once per process with the application context, apart from the instance the app's screen uses, so
 * `appActivity` and permission prompts don't work there and `emit` without `hold` reaches nobody. Calls run
 * in order on one background thread.
 */
object BackgroundBridge {
    private val modules = HashMap<String, NativeModule>()
    private val executor = Executors.newSingleThreadExecutor { Thread(it, "WefterBackgroundBridge") }

    /** Whether [method] of [plugin] can be called with no screen. */
    fun supports(plugin: String, method: String): Boolean =
            GeneratedRegistry.backgroundMethods[plugin]?.contains(method) == true

    /** Calls [method] of [plugin]. [callback] gets the result on any thread, and never throws back here. */
    fun call(context: Context, plugin: String, method: String, payload: JSONObject, callback: (Result<Any>) -> Unit) {
        if (!supports(plugin, method)) {
            callback(
                    Result.failure(
                            WefterError(
                                    "NOT_AVAILABLE_IN_BACKGROUND",
                                    "$plugin.$method can't be called while the app is in the background."
                            )
                    )
            )
            return
        }
        val app = context.applicationContext
        executor.execute {
            try {
                module(plugin, app).invoke(method, payload, callback)
            } catch (e: Exception) {
                callback(Result.failure(e as? WefterError ?: WefterError("PLUGIN_THREW", e.message ?: e.toString())))
            }
        }
    }

    private fun module(plugin: String, app: Context): NativeModule =
            modules.getOrPut(plugin) {
                val dispatcher = BridgeDispatcher(BridgeAccess(emptySet(), emptyMap()), BuildConfig.FLAVOR)
                checkNotNull(GeneratedRegistry.createBackgroundModule(plugin, app, dispatcher)) {
                    "No such plugin: $plugin"
                }
            }
}
