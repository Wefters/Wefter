import UIKit
import WebKit

/// A web view WebKit sees no safe area in, so the page always fills the screen.
final class FullBleedWebView: WKWebView {
    override var safeAreaInsets: UIEdgeInsets { .zero }
}

/// The app's only screen: a full-screen web view running the web app, an optional splash web view on top,
/// and the bridge to native plugins.
///
/// In a `--watch` debug build the page is loaded from the dev server; otherwise from the bundled assets. If
/// the dev server cannot be reached, a message is shown and the connection is retried whenever the app is in
/// the foreground.
final class ViewController: UIViewController {
    private static let bundledURL = URL(string: "\(AssetSchemeHandler.scheme)://\(AssetSchemeHandler.host)/index.html")!
    private static let splashURL = URL(string: "\(AssetSchemeHandler.scheme)://\(AssetSchemeHandler.host)/splash/index.html")!
    private static let blankURL = URL(string: "about:blank")!
    /// Schemes a frame inside the page may load in place.
    private static let frameSchemes: Set<String> = ["http", "https", "about", "data", "blob"]
    /// How often the web content process may crash before giving up and showing a fallback message.
    private static let maxRenderProcessRetries = 3
    /// Crashes further apart than this are counted from zero again, so a long session that crashed once in a
    /// while never ends on the fallback message.
    private static let renderProcessCrashWindowSeconds: TimeInterval = 60
    /// How long the page has to answer the check after the app returns to the foreground.
    private static let foregroundCheckTimeoutSeconds: TimeInterval = 3

    private static let splashFadeTransitionSeconds: TimeInterval = 0.2
    /// `launchBackground` from `wefter.config.json`, shown until the pages have painted.
    private static let launchBackground = UIColor(
        red: CGFloat(BuildConfig.launchBackground.red),
        green: CGFloat(BuildConfig.launchBackground.green),
        blue: CGFloat(BuildConfig.launchBackground.blue),
        alpha: 1
    )
    /// How long to wait for the dev server before treating it as unreachable.
    private static let devServerLoadTimeoutSeconds: TimeInterval = 25
    /// Delay between attempts to reconnect to the dev server.
    private static let devServerRetryIntervalSeconds: TimeInterval = 3

    private static let devServerUnreachableMessage = "Dev server unreachable"

    private var mainWebView: WKWebView!
    private(set) var dispatcher: BridgeDispatcher!
    private var splashWebView: WKWebView?
    private var splashDismissed = false
    /// When the splash page finished loading, so its minimum duration counts from when it is on screen.
    private var splashShownAt: Date?
    private let splashNavigationDelegate = SplashNavigationDelegate()
    private lazy var downloads = WebDownloads(presenter: self)
    /// Websites the app opens over itself with `openWebWindow()`.
    private(set) lazy var webWindows = WebWindows(presenter: self) { [weak self] event in
        self?.dispatcher.emit("__system:webWindow", event)
    }

    /// The status bar, home indicator, gestures and safe area (`systemBars`, `gestures` …).
    let systemUI = SystemUI()
    /// The swipe back while `gestures.swipeBack` is `"page"`, which the page may handle with `onBack()`.
    private(set) lazy var backNavigation = BackNavigation { [weak self] event in
        self?.dispatcher.emit("__system:back", event)
    }

    private var usingDevServer = false
    private var renderProcessCrashCount = 0
    private var lastRenderProcessCrashAt: Date?
    /// Whether the app is in the background. iOS ends the web content process of a suspended app to free
    /// memory; that is not a crash.
    private var isInBackground = false
    /// The last app page the main web view showed, reopened after its web content is replaced.
    private var lastPageURL: URL?
    /// The pending foreground check, cancelled once the page answers.
    private var foregroundCheck: DispatchWorkItem?

    private var devServerWatchdog: DispatchWorkItem?
    private var devServerRetry: DispatchWorkItem?
    private var isForeground = false
    private var devServerUnreachableNotified = false

    /// Host of the dev server, whose pages are allowed to load in the web view.
    private let devServerHost: String? = {
        guard !BuildConfig.devServerURL.isEmpty, let url = URL(string: BuildConfig.devServerURL) else { return nil }
        return url.host
    }()

    /// Scheme, host and port of the dev server: another server on the same host is not the app's own.
    private let devServerOrigin: (scheme: String, host: String, port: Int)? = {
        guard !BuildConfig.devServerURL.isEmpty, let url = URL(string: BuildConfig.devServerURL),
              let scheme = url.scheme?.lowercased(), let host = url.host
        else { return nil }
        return (scheme, host, url.port ?? ViewController.defaultPort(for: scheme))
    }()

    private static func defaultPort(for scheme: String) -> Int {
        scheme == "https" ? 443 : 80
    }

    private func isDevServer(scheme: String?, host: String?, port: Int?) -> Bool {
        guard let devServerOrigin, let scheme = scheme?.lowercased(), let host else { return false }
        return scheme == devServerOrigin.scheme && host == devServerOrigin.host
            && (port ?? Self.defaultPort(for: scheme)) == devServerOrigin.port
    }

    /// Environment name reported to `getPlatformInfo()`.
    private var environmentName: String { WefterFiles.environment }

    /// The app's orientations (`orientation` in `wefter.config.json`), or a lock a plugin set.
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        OrientationLock.shared.supportedOrientations
    }

    /// `systemBars.hidden`, or `setSystemBars({ hidden })`.
    override var prefersStatusBarHidden: Bool { systemUI.barsHidden }
    /// `systemBars.icons`; `auto` suits `launchBackground`.
    override var preferredStatusBarStyle: UIStatusBarStyle { systemUI.statusBarStyle }
    override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation { .fade }
    /// The home indicator fades out with the bars hidden.
    override var prefersHomeIndicatorAutoHidden: Bool { systemUI.barsHidden }
    /// `gestures.edgeProtection`: a first swipe from an edge only shows the indicator, a second one acts.
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge {
        systemUI.defersEdgeGestures ? .all : []
    }

    /// Tells the page the safe area changed: on rotation, and when the bars hide or show.
    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        dispatcher?.emit("__system:safeArea", SystemUI.safeArea(of: view))
    }

    /// Keeps the page drawn from the very top of the screen: no scroll inset, no obscured inset, no offset.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        [mainWebView, splashWebView].compactMap { $0 }.forEach(Self.removeTopInset)
    }

    private static func removeTopInset(_ webView: WKWebView) {
        // UIKit adds insets nobody asked for, then iOS 26 adds edge effects nobody asked for either.
        // Zero all of it. Every. Damn. One.
        let scrollView = webView.scrollView
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.contentInset = .zero
        scrollView.verticalScrollIndicatorInsets = .zero
        if #available(iOS 26.0, *) {
            webView.obscuredContentInsets = .zero
            scrollView.topEdgeEffect.isHidden = true
            scrollView.bottomEdgeEffect.isHidden = true
            scrollView.leftEdgeEffect.isHidden = true
            scrollView.rightEdgeEffect.isHidden = true
        }
        if scrollView.contentOffset.y < 0 {
            scrollView.contentOffset = .zero
        }
        #if DEBUG
        print("[Wefter] frame=\(webView.frame) inset=\(scrollView.contentInset) adjusted=\(scrollView.adjustedContentInset) offset=\(scrollView.contentOffset)")
        #endif
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        edgesForExtendedLayout = .all
        extendedLayoutIncludesOpaqueBars = true
        view.backgroundColor = Self.launchBackground
        systemUI.onChange = { [weak self] in self?.applySystemUI() }

        setUpBridge()
        mainWebView = makePrimaryWebView()
        installFullBleed(mainWebView, at: 0)

        if BuildConfig.splashEnabled {
            setupSplash()
        }

        loadInitialContent()

        NotificationCenter.default.addObserver(
            self, selector: #selector(appDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification, object: nil
        )
        NotificationCenter.default.addObserver(
            self, selector: #selector(appWillResignActive),
            name: UIApplication.willResignActiveNotification, object: nil
        )
        NotificationCenter.default.addObserver(
            self, selector: #selector(appDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification, object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    /// Retries the dev server when the app returns to the foreground, and checks the page still runs after
    /// a stay in the background.
    @objc private func appDidBecomeActive() {
        isForeground = true
        let returningFromBackground = isInBackground
        isInBackground = false
        retryDevServerIfNeeded()
        if returningFromBackground { checkWebContentAfterBackground() }
    }

    /// Pauses dev server retries in the background.
    @objc private func appWillResignActive() {
        isForeground = false
        devServerRetry?.cancel()
        foregroundCheck?.cancel()
    }

    @objc private func appDidEnterBackground() {
        isInBackground = true
    }

    /// Makes sure the page survived the background. iOS may have ended its web content process without
    /// telling us (the web view then has no URL), or left it unable to answer: either way the user sees the
    /// last picture of the page, frozen. The web view is then replaced and reopens the page the user was on.
    private func checkWebContentAfterBackground() {
        // WebKit's idea of "your process died" is sometimes a polite silence and a screenshot of the corpse.
        // So we poke it. No answer in three seconds and it gets a funeral and a replacement.
        guard let webView = mainWebView, splashWebView == nil, presentedViewController == nil else { return }
        guard lastPageURL != nil else { return }
        if webView.url == nil {
            replaceWebContent()
            return
        }
        foregroundCheck?.cancel()
        let check = DispatchWorkItem { [weak self, weak webView] in
            guard let self, let webView, webView === self.mainWebView, self.isForeground,
                  self.presentedViewController == nil
            else { return }
            self.replaceWebContent()
        }
        foregroundCheck = check
        webView.evaluateJavaScript("1") { [weak self] _, _ in
            check.cancel()
            if self?.foregroundCheck === check { self?.foregroundCheck = nil }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.foregroundCheckTimeoutSeconds, execute: check)
    }

    /// Replaces the main web view with a new one that reopens the page the user was on (or the app's start
    /// page), for web content that died or stopped answering.
    private func replaceWebContent() {
        foregroundCheck?.cancel()
        foregroundCheck = nil
        let old = mainWebView
        // The old view still knows its URL after its process is gone, including routes a single-page app
        // changed without a navigation.
        if let url = old?.url, isOwnOrigin(url) { lastPageURL = url }
        old?.stopLoading()
        old?.navigationDelegate = nil
        old?.uiDelegate = nil
        old?.configuration.userContentController.removeAllScriptMessageHandlers()
        old?.removeFromSuperview()

        mainWebView = makePrimaryWebView()
        installFullBleed(mainWebView, at: 0)
        if let url = lastPageURL, isOwnOrigin(url) {
            usingDevServer = isDevServer(scheme: url.scheme, host: url.host, port: url.port)
            if usingDevServer { armDevServerWatchdog() }
            mainWebView.load(URLRequest(url: url))
        } else {
            loadInitialContent(preferDevServer: usingDevServer || isDevServerBuild())
        }
    }

    /// Whether this is a debug build pointed at a dev server.
    private func isDevServerBuild() -> Bool {
        #if DEBUG
        return !BuildConfig.devServerURL.isEmpty
        #else
        return false
        #endif
    }

    /// Tries the dev server again if it is not connected and the app is visible.
    private func retryDevServerIfNeeded() {
        guard isForeground, isDevServerBuild(), !usingDevServer else { return }
        loadInitialContent(preferDevServer: true)
    }

    /// Stops the web view's scroll view from bouncing or adding safe-area insets, so the page stays fixed and
    /// handles scrolling and safe areas itself (`env(safe-area-inset-*)`).
    private static func pinPageToScreen(_ webView: WKWebView) {
        let scrollView = webView.scrollView
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.contentInset = .zero
        scrollView.automaticallyAdjustsScrollIndicatorInsets = false
        scrollView.bounces = false
        scrollView.alwaysBounceVertical = false
        scrollView.alwaysBounceHorizontal = false
    }

    /// Shows the launch colour instead of white while the web view's content process starts and its page
    /// loads, so the launch screen hands over without a white flash.
    private static func showLaunchBackground(in webView: WKWebView) {
        webView.isOpaque = false
        webView.backgroundColor = launchBackground
        webView.scrollView.backgroundColor = launchBackground
    }

    /// Adds a view at `index` that fills the whole screen.
    private func installFullBleed(_ subview: UIView, at index: Int) {
        subview.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(subview, at: index)
        NSLayoutConstraint.activate([
            subview.topAnchor.constraint(equalTo: view.topAnchor),
            subview.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            subview.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            subview.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
    }

    /// A web view configuration that serves `app://local/` from the bundle. Media behaves as in Safari:
    /// videos with `playsinline` play in the page, muted videos may autoplay, and elements can go fullscreen.
    private func makeSchemeAwareConfiguration() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(AssetSchemeHandler(), forURLScheme: AssetSchemeHandler.scheme)
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .audio
        if #available(iOS 16.4, *) {
            config.preferences.isElementFullscreenEnabled = true
        }
        return config
    }

    /// Whether `url` is one of the app's own pages: the bundled app, or the dev server in debug builds.
    /// Scheme, host and port must all match, so another server on the same host (`localhost:8787` next to
    /// the dev server's `localhost:5173`) is not the app's own.
    func isOwnOrigin(_ url: URL) -> Bool {
        (url.scheme == AssetSchemeHandler.scheme && url.host == AssetSchemeHandler.host)
            || isDevServer(scheme: url.scheme, host: url.host, port: url.port)
    }

    /// Whether `origin` is one of the app's own pages.
    func isOwnOrigin(_ origin: WKSecurityOrigin) -> Bool {
        (origin.protocol == AssetSchemeHandler.scheme && origin.host == AssetSchemeHandler.host)
            || isDevServer(scheme: origin.protocol, host: origin.host, port: origin.port == 0 ? nil : origin.port)
    }

    /// Creates the bridge and the plugins, once for this screen: the `__system` module, deep links and held
    /// plugin events for the page, and ``PluginHost`` for the app's lifecycle.
    private func setUpBridge() {
        let access = BridgeAccess(
            isOwnOrigin: { [weak self] origin in self?.isOwnOrigin(origin) ?? false },
            grants: BuildConfig.framePluginGrants
        )
        let newDispatcher = BridgeDispatcher(access: access)
        dispatcher = newDispatcher
        let plugins = GeneratedRegistry.registerAll(dispatcher: newDispatcher, viewController: self)
        newDispatcher.register("__system", module: SystemModule(viewController: self))
        PluginHost.shared.setPlugins(plugins)
        DeepLinkInbox.shared.setListener { [weak newDispatcher] in
            newDispatcher?.emit("__system:deepLink", [:])
        }
        EventInbox.shared.setListener { [weak newDispatcher] name in
            newDispatcher?.emit("__system:events", ["name": name])
        }
    }

    /// Creates the main web view: injects the environment name, hides the keyboard's form bar unless the
    /// config keeps it, connects the bridge, answers `navigator.geolocation` natively, and enables Safari
    /// inspection in debug builds.
    private func makePrimaryWebView() -> WKWebView {
        let config = makeSchemeAwareConfiguration()

        let userContentController = WKUserContentController()

        let envScript = WKUserScript(
            source: "window.__WEFTER_IOS_ENV__ = \(Self.jsStringLiteral(environmentName));",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        userContentController.addUserScript(envScript)
        userContentController.addUserScript(WebGeolocation.userScript)
        userContentController.addUserScript(WebDownloads.userScript)
        systemUI.userScripts().forEach(userContentController.addUserScript)
        config.userContentController = userContentController
        config.mediaTypesRequiringUserActionForPlayback = SystemUI.autoplay ? [] : .audio

        let webView = FullBleedWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        let geolocation = WebGeolocation(webView: webView) { [weak self] origin in
            self?.isOwnOrigin(origin) ?? false
        }
        userContentController.add(geolocation, name: WebGeolocation.messageHandlerName)
        Self.pinPageToScreen(webView)
        Self.showLaunchBackground(in: webView)
        FormAccessoryBar.apply(to: webView)

        dispatcher.attach(webView)
        config.userContentController.add(dispatcher, name: BridgeDispatcher.messageHandlerName)

        #if DEBUG
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }
        #endif

        backNavigation.attach(to: webView, in: view)
        backNavigation.setSwipeEnabled(systemUI.swipeBack == "page")
        systemUI.apply(to: webView)

        return webView
    }

    /// Applies changed system bar and gesture settings to the screen and the page.
    private func applySystemUI() {
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
        systemUI.apply(to: mainWebView)
        systemUI.applyScript(to: mainWebView)
        backNavigation.setSwipeEnabled(systemUI.swipeBack == "page")
    }

    /// Shows the splash page over the app. It is dismissed when the app calls `hideSplash()`, or after the
    /// minimum duration when it does not wait for the app, and in either case after the maximum duration.
    private func setupSplash() {
        let config = makeSchemeAwareConfiguration()
        let splash = FullBleedWebView(frame: .zero, configuration: config)
        Self.pinPageToScreen(splash)
        Self.showLaunchBackground(in: splash)
        splashNavigationDelegate.onFinish = { [weak self] in self?.splashDidAppear() }
        splashNavigationDelegate.onFail = { [weak self] in self?.dismissSplash(respectingMinimum: false) }
        splash.navigationDelegate = splashNavigationDelegate

        installFullBleed(splash, at: 1)
        splash.load(URLRequest(url: Self.splashURL))
        splashWebView = splash

        if BuildConfig.splashWaitForReady {
            dispatcher.subscribeHook("hideSplash") { [weak self] in self?.dismissSplash() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + BuildConfig.splashMaxDurationMs / 1000) { [weak self] in
            self?.dismissSplash(respectingMinimum: false)
        }
    }

    /// Starts the minimum duration once the splash page has loaded, and the timer when it does not wait for
    /// the app.
    private func splashDidAppear() {
        guard splashShownAt == nil, !splashDismissed else { return }
        splashShownAt = Date()
        if !BuildConfig.splashWaitForReady {
            DispatchQueue.main.asyncAfter(deadline: .now() + BuildConfig.splashMinDurationMs / 1000) { [weak self] in
                self?.dismissSplash()
            }
        }
    }

    /// Fades the splash out. With `respectingMinimum`, a splash that is on screen first stays for its minimum
    /// duration; one that has not appeared yet is removed at once, since the app is already ready.
    private func dismissSplash(respectingMinimum: Bool = true) {
        guard let splash = splashWebView, !splashDismissed else { return }
        splashDismissed = true

        var remainingMs: Double = 0
        if respectingMinimum, let shownAt = splashShownAt {
            remainingMs = max(0, BuildConfig.splashMinDurationMs - Date().timeIntervalSince(shownAt) * 1000)
        }
        let fadeSeconds = BuildConfig.splashFadeTransition ? Self.splashFadeTransitionSeconds : 0
        DispatchQueue.main.asyncAfter(deadline: .now() + remainingMs / 1000) { [weak self] in
            UIView.animate(
                withDuration: fadeSeconds,
                animations: { splash.alpha = 0 },
                completion: { _ in
                    splash.removeFromSuperview()
                    self?.splashWebView = nil
                }
            )
        }
    }

    /// Loads the dev server when this build uses one, else the bundled app. A dev server build that is not
    /// connected shows a blank page instead of stale bundled assets.
    private func loadInitialContent(preferDevServer: Bool = true) {
        #if DEBUG
        let isDevServerBuild = !BuildConfig.devServerURL.isEmpty
        #else
        let isDevServerBuild = false
        #endif

        if preferDevServer, isDevServerBuild, let url = URL(string: BuildConfig.devServerURL) {
            usingDevServer = true
            armDevServerWatchdog()
            mainWebView.load(URLRequest(url: url))
        } else if isDevServerBuild {
            usingDevServer = false
            mainWebView.load(URLRequest(url: Self.blankURL))
        } else {
            usingDevServer = false
            mainWebView.load(URLRequest(url: Self.bundledURL))
        }
    }

    /// Treats the dev server as unreachable if the page has not loaded in time.
    private func armDevServerWatchdog() {
        devServerWatchdog?.cancel()
        let watchdog = DispatchWorkItem { [weak self] in
            guard let self, self.usingDevServer else { return }
            self.handleDevServerUnreachable()
        }
        devServerWatchdog = watchdog
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.devServerLoadTimeoutSeconds, execute: watchdog)
    }

    /// Cancels the dev server load timeout.
    private func clearDevServerWatchdog() {
        devServerWatchdog?.cancel()
        devServerWatchdog = nil
    }

    /// Shows the "unreachable" message once, clears the page and schedules a retry.
    private func handleDevServerUnreachable() {
        clearDevServerWatchdog()
        guard usingDevServer else { return }
        usingDevServer = false
        if !devServerUnreachableNotified {
            devServerUnreachableNotified = true
            showDevServerUnreachableMessage()
        }
        mainWebView.stopLoading()
        mainWebView.load(URLRequest(url: Self.blankURL))
        scheduleDevServerRetry()
    }

    /// Tries the dev server again after a short delay.
    private func scheduleDevServerRetry() {
        devServerRetry?.cancel()
        let retry = DispatchWorkItem { [weak self] in self?.retryDevServerIfNeeded() }
        devServerRetry = retry
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.devServerRetryIntervalSeconds, execute: retry)
    }

    /// Alerts the developer that the dev server could not be reached.
    private func showDevServerUnreachableMessage() {
        let alert = UIAlertController(title: nil, message: Self.devServerUnreachableMessage, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }

    /// Shown when the web content keeps crashing.
    private func showRendererDeadFallback() {
        let label = UILabel()
        label.text = WefterText.get("app.crashed")
        label.textAlignment = .center
        label.numberOfLines = 0
        label.font = .systemFont(ofSize: 16)
        label.backgroundColor = .systemBackground
        installFullBleed(label, at: view.subviews.count)
    }

    /// A string as a quoted JavaScript literal.
    private static func jsStringLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]) else {
            return "\"\""
        }
        return String(data: data, encoding: .utf8) ?? "\"\""
    }
}

extension ViewController: WKNavigationDelegate {
    /// A new page started showing: it registers its own back listeners and gets the current gesture CSS.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard webView === mainWebView else { return }
        if let url = webView.url, isOwnOrigin(url) { lastPageURL = url }
        backNavigation.onPageStarted()
        systemUI.applyScript(to: webView)
        Self.removeTopInset(webView)
    }

    /// A page finished loading: the dev server is reachable again, and plugins get the `appReady` hook.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        systemUI.applyScript(to: webView)

        if usingDevServer {
            clearDevServerWatchdog()
            devServerRetry?.cancel()
            devServerUnreachableNotified = false
        }

        systemUI.apply(to: webView)
        dispatcher.dispatchHook("appReady")
    }

    /// Keeps navigation inside the app's own origin (bundled or dev server). Other web pages open in Safari,
    /// and `tel:`, `mailto:`, `sms:` and other app links in their apps (see ``ExternalLinks``). Frames
    /// inside a page load in place, and `<a download>` links are downloaded (see ``WebDownloads``).
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        let isFrame = !(navigationAction.targetFrame?.isMainFrame ?? true)
        if isOwnOrigin(url) || scheme == "about" || (isFrame && Self.frameSchemes.contains(scheme)) {
            decisionHandler(.allow)
            return
        }

        ExternalLinks.open(url, from: self)
        decisionHandler(.cancel)
    }

    /// Downloads responses sent as attachments, or that the web view cannot show.
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        let disposition = (navigationResponse.response as? HTTPURLResponse)?
            .value(forHTTPHeaderField: "Content-Disposition")?
            .lowercased()
        if disposition?.hasPrefix("attachment") == true || !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloads.track(download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        downloads.track(download)
    }

    /// Treats a failed load of the dev server as unreachable (debug builds only).
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        #if DEBUG
        let nsError = error as NSError
        let failedHost =
            (nsError.userInfo[NSURLErrorFailingURLErrorKey] as? URL)?.host
            ?? (nsError.userInfo[NSURLErrorFailingURLStringErrorKey] as? String).flatMap { URL(string: $0)?.host }

        guard usingDevServer, let failedHost, failedHost == devServerHost else { return }
        handleDevServerUnreachable()
        #endif
    }

    /// Recreates the web view after its content process ends, reopening the page the user was on. Only
    /// crashes in the foreground count toward the fallback message, and only when they come within a minute
    /// of each other: iOS ends the process of a suspended app to free memory, and that is not a crash.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === mainWebView else { return }
        // iOS reaps the web process of a backgrounded app like it's spring cleaning. Counting that as a crash
        // meant four trips to Safari and the app declared itself dead. Not anymore.
        if !isInBackground && UIApplication.shared.applicationState == .active {
            let now = Date()
            if let last = lastRenderProcessCrashAt, now.timeIntervalSince(last) > Self.renderProcessCrashWindowSeconds {
                renderProcessCrashCount = 0
            }
            lastRenderProcessCrashAt = now
            renderProcessCrashCount += 1
            if renderProcessCrashCount > Self.maxRenderProcessRetries {
                webView.removeFromSuperview()
                showRendererDeadFallback()
                return
            }
        }
        replaceWebContent()
    }
}

/// Reports when the splash page has loaded, or could not be shown.
private final class SplashNavigationDelegate: NSObject, WKNavigationDelegate {
    var onFinish: (() -> Void)?
    var onFail: (() -> Void)?

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        onFinish?()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        onFail?()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        onFail?()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        onFail?()
    }
}
