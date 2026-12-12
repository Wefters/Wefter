import UIKit

/// App entry point. The window and web view are set up per scene in `SceneDelegate`. Starts ``PluginHost``
/// at launch (which runs the plugins' launch hooks), passes it the remote notification and background
/// callbacks, and answers the supported orientations from ``OrientationLock``.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        PluginHost.shared.start(launchOptions: launchOptions)
        return true
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PluginHost.shared.didRegisterForRemoteNotifications(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PluginHost.shared.didFailToRegisterForRemoteNotifications(error: error)
    }

    /// A silent push woke the app, or a push arrived while it runs.
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        PluginHost.shared.didReceiveRemoteNotification(userInfo, completion: completionHandler)
    }

    func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        PluginHost.shared.handleEventsForBackgroundURLSession(identifier, completion: completionHandler)
    }

    /// The orientations the app allows now: a lock a plugin set, or the app's own from `Info.plist`.
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        OrientationLock.shared.supportedOrientations
    }
}
