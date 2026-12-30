import Foundation
#if canImport(UIKit)
import BackgroundTasks
import UIKit
import UserNotifications
#endif

/// Base class for native plugins. Subclasses expose methods to JavaScript with `func name(payload:callback:)
/// throws` marked as bridge methods, and settle each call with `resolve` or `reject`.
///
/// A plugin lives as long as the app's screen: it is created once, even when the web view is rebuilt after
/// its content process crashed. Override the `app…`, `handle…` and notification methods to follow the app's
/// lifecycle; ``PluginHost`` calls them.
///
/// Some code has to run when there is no screen yet, or none at all: an SDK that starts at launch, a silent
/// push or a background task that wakes the app. Override the `class func` hooks for that
/// (``appDidFinishLaunching(options:)``, ``didReceiveRemoteNotification(_:completion:)``,
/// ``performBackgroundTask(_:)``, ``handleEventsForBackgroundURLSession(_:completion:)``,
/// ``didReceiveNotificationResponse(_:completion:)``). They run on the main thread, in `wefter.config.json` plugin order, and an error one throws is logged with the plugin's name
/// without stopping the other plugins. To reach the page from them, use ``holdEvent(_:_:)``, or the plugin's
/// instance through `WefterBridge.plugin(withId:)` when the screen exists.
open class WefterPlugin {
    public let dispatcher: BridgeDispatcher

    #if canImport(UIKit)

    public weak var viewController: UIViewController?

    /// Creates the plugin. `viewController` is the screen hosting the web view, for presenting native UI.
    public required init(dispatcher: BridgeDispatcher, viewController: UIViewController?) {
        self.dispatcher = dispatcher
        self.viewController = viewController
    }
    #else
    public required init(dispatcher: BridgeDispatcher) {
        self.dispatcher = dispatcher
    }
    #endif

    /// Completes a call successfully with `data`.
    public func resolve(_ callback: (Result<Any, Error>) -> Void, data: [String: Any] = [:]) {
        callback(.success(data))
    }

    /// Fails a call with an error code and message.
    public func reject(_ callback: (Result<Any, Error>) -> Void, code: String, message: String) {
        callback(.failure(WefterError(code: code, message: message)))
    }

    /// Sends an event to JavaScript listeners registered with `registerHook(hookName, …)`.
    ///
    /// With `hold`, the event waits in ``EventInbox`` until the page listens for `hookName`, so it is not
    /// lost when it happens before the page has loaded (a notification tap that launched the app). Without
    /// it, only listeners registered at that moment get it. With `persist` as well, it is kept on disk and
    /// survives the app being ended, for up to a week.
    public func emit(_ hookName: String, _ data: [String: Any], hold: Bool = false, persist: Bool = false) {
        if hold || persist {
            EventInbox.shared.hold(hookName, data, persist: persist)
        } else {
            dispatcher.emit(hookName, data)
        }
    }

    /// Opens this app's page in the Settings app, where the user can change its permissions.
    public func openAppSettings() {
        Permissions.openAppSettings()
    }

    #if canImport(UIKit)

    /// The app became active (in front and receiving events).
    open func appDidBecomeActive() {}

    /// The app is about to become inactive (a call, the app switcher, going to the background).
    open func appWillResignActive() {}

    /// The app went to the background.
    open func appDidEnterBackground() {}

    /// The app is coming back from the background.
    open func appWillEnterForeground() {}

    /// A URL opened the running app (a custom scheme). Return `true` when the plugin handled it; otherwise
    /// it is treated as a deep link.
    open func handleOpenURL(_ url: URL) -> Bool { false }

    /// A user activity continued in the running app (a Universal Link, Handoff). Return `true` when the
    /// plugin handled it; otherwise a web link in it is treated as a deep link.
    open func handleUserActivity(_ userActivity: NSUserActivity) -> Bool { false }

    /// The app registered for remote notifications and got its device token.
    open func didRegisterForRemoteNotifications(deviceToken: Data) {}

    /// Registering for remote notifications failed.
    open func didFailToRegisterForRemoteNotifications(error: Error) {}

    /// How to show `notification`, which arrived while the app is in front. Return `nil` to leave it to
    /// another plugin; when no plugin answers, iOS shows nothing.
    open func presentationOptions(for notification: UNNotification) -> UNNotificationPresentationOptions? { nil }

    /// The user acted on a notification (a tap, or an action button), possibly launching the app. Return
    /// `true` when the plugin handled it.
    open func handleNotificationResponse(_ response: UNNotificationResponse) -> Bool { false }

    // MARK: App hooks (no plugin instance)

    /// Runs once when the app launches, before any screen or plugin instance exists. Start SDKs here.
    ///
    /// Hooks run in `wefter.config.json` plugin order, but don't rely on that: another plugin's launch hook
    /// may not have run, or may have failed. Keep it short, since the first screen waits for it.
    open class func appDidFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) throws {}

    /// A remote notification arrived: a silent push (`content-available: 1`) that woke the app in the
    /// background, or any push while the app runs. Needs `remote-notification` in `UIBackgroundModes`
    /// (`ios.infoPlist` in `plugin.json`).
    ///
    /// Return `true` when the push is the plugin's, then call `completion` once its work is done, within about
    /// 30 seconds; return `false` to leave it to other plugins without calling `completion`.
    open class func didReceiveRemoteNotification(
        _ userInfo: [AnyHashable: Any],
        completion: @escaping (UIBackgroundFetchResult) -> Void
    ) throws -> Bool { false }

    /// iOS started one of the background tasks the plugin declares in `ios.backgroundTasks` (`task.identifier`
    /// says which). Do the work, set `task.expirationHandler` to stop when time runs out, and call
    /// `task.setTaskCompleted(success:)`. Schedule the next run with `BGTaskScheduler.shared.submit(_:)`.
    ///
    /// The default ends the task as failed.
    open class func performBackgroundTask(_ task: BGTask) throws {
        task.setTaskCompleted(success: false)
    }

    /// Events for a background `URLSession` are waiting, and iOS launched or woke the app to deliver them.
    /// Return `true` when `identifier` is one of the plugin's sessions, then recreate that session and call
    /// `completion` from its delegate's `urlSessionDidFinishEvents(forBackgroundURLSession:)`.
    open class func handleEventsForBackgroundURLSession(
        _ identifier: String,
        completion: @escaping () -> Void
    ) throws -> Bool { false }

    /// The user acted on a notification, whether or not the app has a screen. Called before the plugins'
    /// ``handleNotificationResponse(_:)``, for buttons that work without opening the app: iOS then starts the
    /// app in the background, where no plugin instance may ever exist.
    ///
    /// Return `true` when the plugin deals with it here, then call `completion` once its work is done, within
    /// about 30 seconds. Return `false`, without calling `completion`, to leave it to other plugins and to
    /// ``handleNotificationResponse(_:)``. Leave taps that open the app to that method, as the page is
    /// about to load then.
    open class func didReceiveNotificationResponse(
        _ response: UNNotificationResponse,
        completion: @escaping () -> Void
    ) throws -> Bool { false }

    /// Holds an event for the page until it listens for `hookName`, like `emit(_:_:hold: true)`. For the app
    /// hooks above, which have no instance to emit from. With `persist` the event also survives the app being
    /// ended.
    public class func holdEvent(_ hookName: String, _ data: [String: Any], persist: Bool = false) {
        EventInbox.shared.hold(hookName, data, persist: persist)
    }
    #endif
}
