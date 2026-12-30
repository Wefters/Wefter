import BackgroundTasks
import UIKit
import UserNotifications

/// Passes the app's lifecycle and system callbacks to the plugins.
///
/// `AppDelegate` starts it when the app launches, so it is the notification centre's delegate before launch
/// finishes, as iOS requires to deliver a notification tap that launched the app. The plugins are created
/// later, with the app's screen; callbacks that arrive before that wait here until ``setPlugins(_:)``.
///
/// Callbacks that can come with no screen at all (launch, silent pushes, background tasks, background URL
/// sessions, notification buttons) go to the plugins' `class func` hooks instead, through `GeneratedRegistry.pluginTypes`, in
/// `wefter.config.json` plugin order. A hook that throws is logged with the plugin's name and the other
/// plugins' hooks still run.
final class PluginHost: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PluginHost()

    private(set) var plugins: [WefterPlugin] = []
    private var hasPlugins = false
    private var pendingResponses: [(UNNotificationResponse, () -> Void)] = []
    private var pendingToken: Data?
    private var pendingTokenError: Error?

    private override init() {}

    /// Becomes the notification centre's delegate, starts following the app's lifecycle, runs the plugins'
    /// launch hooks and registers their background tasks. Call from
    /// `application(_:didFinishLaunchingWithOptions:)`: iOS only accepts background tasks registered before
    /// launch finishes.
    func start(launchOptions: [UIApplication.LaunchOptionsKey: Any]?) {
        UNUserNotificationCenter.current().delegate = self
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        for (name, type) in GeneratedRegistry.pluginTypes {
            Self.runHook(name, "appDidFinishLaunching") { try type.appDidFinishLaunching(options: launchOptions) }
        }
        registerBackgroundTasks()
    }

    /// Runs one plugin's hook. An error it throws is logged with the plugin's name, and `nil` is returned.
    @discardableResult
    static func runHook<T>(_ plugin: String, _ hook: String, _ body: () throws -> T) -> T? {
        do {
            return try body()
        } catch {
            NSLog("[Wefter] Plugin \"%@\" failed in %@: %@", plugin, hook, String(describing: error))
            return nil
        }
    }

    /// Registers the `ios.backgroundTasks` of every plugin with `BGTaskScheduler`; each runs the plugin's
    /// `performBackgroundTask` on the main queue. `wefter sync` lists them in
    /// `BGTaskSchedulerPermittedIdentifiers`, which iOS requires.
    private func registerBackgroundTasks() {
        // Must happen before launch finishes or BGTaskScheduler throws a tantrum and kills the app. No pressure.
        for (identifier, name, type) in GeneratedRegistry.backgroundTasks {
            let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
                if Self.runHook(name, "performBackgroundTask", { try type.performBackgroundTask(task) }) == nil {
                    task.setTaskCompleted(success: false)
                }
            }
            if !registered {
                NSLog("[Wefter] Plugin \"%@\": background task %@ could not be registered", name, identifier)
            }
        }
    }

    /// Offers a remote notification to every plugin and calls `completion` once each plugin that took it is
    /// done: with `.newData` if any got new data, otherwise `.failed` if any failed, otherwise `.noData`.
    func didReceiveRemoteNotification(
        _ userInfo: [AnyHashable: Any],
        completion: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        // Herding cats: every plugin gets the push, some call back twice, some call back late, some never.
        // `settled` makes sure each one counts once, so the DispatchGroup doesn't go fucking negative and crash.
        let group = DispatchGroup()
        var results: [UIBackgroundFetchResult] = []
        for (name, type) in GeneratedRegistry.pluginTypes {
            group.enter()
            var settled = false
            /// Counts the plugin once, on the main queue, however often or late it calls back.
            let settle: (UIBackgroundFetchResult?) -> Void = { result in
                let finish = {
                    guard !settled else { return }
                    settled = true
                    if let result { results.append(result) }
                    group.leave()
                }
                if Thread.isMainThread { finish() } else { DispatchQueue.main.async(execute: finish) }
            }
            let took = Self.runHook(name, "didReceiveRemoteNotification") {
                try type.didReceiveRemoteNotification(userInfo, completion: { settle($0) })
            }
            switch took {
            case .none: settle(.failed)
            case .some(false): settle(nil)
            case .some(true): break
            }
        }
        group.notify(queue: .main) {
            if results.contains(.newData) {
                completion(.newData)
            } else if results.contains(.failed) {
                completion(.failed)
            } else {
                completion(.noData)
            }
        }
    }

    /// Hands waiting background `URLSession` events to the plugin that owns the session, or completes at once
    /// when none does.
    func handleEventsForBackgroundURLSession(_ identifier: String, completion: @escaping () -> Void) {
        for (name, type) in GeneratedRegistry.pluginTypes {
            let took = Self.runHook(name, "handleEventsForBackgroundURLSession") {
                try type.handleEventsForBackgroundURLSession(identifier, completion: completion)
            }
            if took == true { return }
        }
        completion()
    }

    /// Sets the plugins and hands them what arrived before they existed.
    func setPlugins(_ plugins: [WefterPlugin]) {
        self.plugins = plugins
        hasPlugins = true
        if let token = pendingToken {
            pendingToken = nil
            plugins.forEach { $0.didRegisterForRemoteNotifications(deviceToken: token) }
        }
        if let error = pendingTokenError {
            pendingTokenError = nil
            plugins.forEach { $0.didFailToRegisterForRemoteNotifications(error: error) }
        }
        let responses = pendingResponses
        pendingResponses.removeAll()
        for (response, done) in responses {
            deliver(response)
            done()
        }
    }

    /// Offers a URL that opened the running app to the plugins; `true` when one handled it.
    func handleOpenURL(_ url: URL) -> Bool {
        plugins.contains { $0.handleOpenURL(url) }
    }

    /// Offers a continued user activity to the plugins; `true` when one handled it.
    func handleUserActivity(_ userActivity: NSUserActivity) -> Bool {
        plugins.contains { $0.handleUserActivity(userActivity) }
    }

    func didRegisterForRemoteNotifications(deviceToken: Data) {
        if hasPlugins {
            plugins.forEach { $0.didRegisterForRemoteNotifications(deviceToken: deviceToken) }
        } else {
            pendingToken = deviceToken
        }
    }

    func didFailToRegisterForRemoteNotifications(error: Error) {
        if hasPlugins {
            plugins.forEach { $0.didFailToRegisterForRemoteNotifications(error: error) }
        } else {
            pendingTokenError = error
        }
    }

    // MARK: UNUserNotificationCenterDelegate

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let options = plugins.lazy.compactMap { $0.presentationOptions(for: notification) }.first
        completionHandler(options ?? [])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        for (name, type) in GeneratedRegistry.pluginTypes {
            let took = Self.runHook(name, "didReceiveNotificationResponse") {
                try type.didReceiveNotificationResponse(response, completion: Self.onceOnMain(completionHandler))
            }
            if took == true { return }
        }
        guard hasPlugins else {
            pendingResponses.append((response, completionHandler))
            return
        }
        deliver(response)
        completionHandler()
    }

    /// Wraps a system completion handler so a plugin can call it from any thread and more than once.
    private static func onceOnMain(_ handler: @escaping () -> Void) -> () -> Void {
        var called = false
        return {
            DispatchQueue.main.async {
                guard !called else { return }
                called = true
                handler()
            }
        }
    }

    private func deliver(_ response: UNNotificationResponse) {
        _ = plugins.contains { $0.handleNotificationResponse(response) }
    }

    // MARK: Lifecycle

    @objc private func didBecomeActive() { plugins.forEach { $0.appDidBecomeActive() } }
    @objc private func willResignActive() { plugins.forEach { $0.appWillResignActive() } }
    @objc private func didEnterBackground() { plugins.forEach { $0.appDidEnterBackground() } }
    @objc private func willEnterForeground() { plugins.forEach { $0.appWillEnterForeground() } }
}
