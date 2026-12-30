import Foundation

/// Calls plugin methods with no screen, for native code that runs while the app is closed (background
/// jobs, pushes) and for plugins that use another plugin.
///
/// Only the methods a plugin lists in `backgroundMethods` in its `plugin.json` can be called. The plugin is
/// created once per process with no view controller, apart from the instance the app's screen uses, so it
/// can't show anything and `emit` without `hold` reaches nobody. Calls run on the main thread, like calls
/// from the page.
public enum BackgroundBridge {
    /// Used on the main thread only.
    private static var modules: [String: NativeModule] = [:]
    /// Plugins may keep only a weak or unowned dispatcher, so it is kept here.
    private static let dispatcher = BridgeDispatcher(access: BridgeAccess(isOwnOrigin: { _ in false }, grants: [:]))

    /// Whether `method` of `plugin` can be called with no screen.
    public static func supports(_ plugin: String, _ method: String) -> Bool {
        GeneratedRegistry.backgroundMethods[plugin]?.contains(method) == true
    }

    /// Calls `method` of `plugin`. `callback` gets the result on any thread.
    public static func call(
        _ plugin: String,
        _ method: String,
        payload: [String: Any],
        callback: @escaping (Result<Any, Error>) -> Void
    ) {
        guard supports(plugin, method) else {
            callback(.failure(WefterError(
                code: "NOT_AVAILABLE_IN_BACKGROUND",
                message: "\(plugin).\(method) can't be called while the app is in the background.")))
            return
        }
        let run = {
            guard let module = modules[plugin] ?? GeneratedRegistry.createBackgroundModule(plugin, dispatcher: dispatcher)
            else {
                callback(.failure(WefterError(code: "UNKNOWN_PLUGIN", message: "No such plugin: \(plugin)")))
                return
            }
            modules[plugin] = module
            do {
                try module.invoke(method: method, payload: payload, callback: callback)
            } catch {
                callback(.failure(error))
            }
        }
        if Thread.isMainThread { run() } else { DispatchQueue.main.async(execute: run) }
    }
}
