import Foundation

/// Holds plugin events until the web app takes them through `__system.takeEvents`, for events that can
/// happen before the page listens: a notification tap that launched the app, for example. Plugins add them
/// with `emit(_:_:hold: true)`.
///
/// Like ``DeepLinkInbox`` it lives for the whole process, so events survive a page reload or a web content
/// process crash. An event held with `persist` is also written to a file, so it survives the process ending:
/// a reply typed into a notification while the app is closed waits there for the next time the app opens,
/// for a week at most. `@wefterjs/core` takes the events of a name when the first listener for it registers,
/// and again whenever the inbox says more arrived. Thread-safe.
final class EventInbox {
    static let shared = EventInbox(
        file: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("wefter-events.json"))

    /// Events of one name kept while nobody takes them; older ones are dropped beyond this.
    private static let maxPerName = 20
    private static let maxAge: TimeInterval = 7 * 24 * 3600

    /// `savedAt` is when a persisted event happened, or `nil` for one kept in memory only.
    private struct Event {
        let data: [String: Any]
        let savedAt: Double?
    }

    private let file: URL
    private let lock = NSLock()
    private var held: [String: [Event]] = [:]
    private var onHold: ((String) -> Void)?
    private var loaded = false

    init(file: URL) {
        self.file = file
    }

    /// Keeps `data` under `name` and tells the listener. With `persist` it also survives the process ending;
    /// `data` must then be valid JSON.
    func hold(_ name: String, _ data: [String: Any], persist: Bool = false) {
        lock.lock()
        load()
        let isSaved = persist && JSONSerialization.isValidJSONObject(data)
        if persist && !isSaved { NSLog("[Wefter] The event %@ isn't valid JSON, so it can't be saved", name) }
        var events = held[name] ?? []
        events.append(Event(data: data, savedAt: isSaved ? Date().timeIntervalSince1970 : nil))
        let dropped = events.prefix(max(0, events.count - Self.maxPerName))
        held[name] = Array(events.dropFirst(dropped.count))
        if isSaved || dropped.contains(where: { $0.savedAt != nil }) { save() }
        let listener = onHold
        lock.unlock()
        listener?(name)
    }

    /// Returns the events held under `name`, oldest first, and forgets them.
    func take(_ name: String) -> [[String: Any]] {
        lock.lock()
        defer { lock.unlock() }
        load()
        let events = held.removeValue(forKey: name) ?? []
        if events.contains(where: { $0.savedAt != nil }) { save() }
        return events.map(\.data)
    }

    /// Sets the callback run with the name of each event that arrives (the page then takes it).
    func setListener(_ listener: ((String) -> Void)?) {
        lock.lock()
        onHold = listener
        lock.unlock()
    }

    /// Reads the events an earlier process left. A file that can't be read yet, as the phone hasn't been
    /// unlocked since it started, is tried again next time.
    private func load() {
        guard !loaded else { return }
        guard FileManager.default.fileExists(atPath: file.path) else {
            loaded = true
            return
        }
        guard let bytes = try? Data(contentsOf: file) else { return }
        loaded = true
        let saved = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: [[String: Any]]] ?? [:]
        let oldest = Date().timeIntervalSince1970 - Self.maxAge
        for (name, entries) in saved {
            let events = entries.compactMap { entry -> Event? in
                guard let at = entry["at"] as? Double, at >= oldest, let data = entry["data"] as? [String: Any]
                else { return nil }
                return Event(data: data, savedAt: at)
            }
            if !events.isEmpty { held[name] = events + (held[name] ?? []) }
        }
    }

    /// Writes the persisted events, unless the ones already in the file couldn't be read yet.
    private func save() {
        guard loaded else { return }
        let saved = held.compactMapValues { events -> [[String: Any]]? in
            let kept = events.compactMap { event in event.savedAt.map { ["at": $0, "data": event.data] as [String: Any] } }
            return kept.isEmpty ? nil : kept
        }
        do {
            if saved.isEmpty {
                try? FileManager.default.removeItem(at: file)
                return
            }
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: saved)
                .write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var target = file
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try target.setResourceValues(values)
        } catch {
            NSLog("[Wefter] Held events could not be saved: %@", error.localizedDescription)
        }
    }
}
