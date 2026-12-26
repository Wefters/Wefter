package dev.wefter.bridge

import android.content.Context
import android.util.Log
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * Holds plugin events until the web app takes them through `__system.takeEvents`, for events that can
 * happen before the page listens: a notification tap that launched the app, for example. Plugins add them
 * with `emit(name, data, hold = true)`.
 *
 * Like [DeepLinkInbox] it lives for the whole process, so events survive a page reload or a renderer
 * crash. An event held with `persist` is also written to a file, so it survives the process ending: a reply
 * typed into a notification while the app is closed waits there for the next time the app opens, for a week
 * at most. `@wefterjs/core` takes the events of a name when the first listener for it registers, and again
 * whenever the inbox says more arrived. Its methods are synchronised because plugins call it from any thread.
 */
object EventInbox {
    /** Events of one name kept while nobody takes them; older ones are dropped beyond this. */
    private const val MAX_PER_NAME = 20
    private const val MAX_AGE_MS = 7 * 24 * 3_600_000L

    /** [savedAt] is when a persisted event happened, or `null` for one kept in memory only. */
    private class Event(val data: JSONObject, val savedAt: Long?)

    private val held = LinkedHashMap<String, ArrayDeque<Event>>()
    private var onHold: ((String) -> Unit)? = null
    private var file: File? = null
    private var loaded = false

    /** Says where persisted events are kept. Called when the process starts, before any plugin runs. */
    @Synchronized
    fun open(context: Context) = open(File(context.noBackupFilesDir, "wefter-events.json"))

    @Synchronized
    internal fun open(events: File) {
        file = events
        loaded = false
        held.clear()
    }

    /** Keeps [data] under [name] and tells the listener. With [persist] it also survives the process ending. */
    fun hold(name: String, data: JSONObject, persist: Boolean = false) {
        val listener =
                synchronized(this) {
                    load()
                    val events = held.getOrPut(name) { ArrayDeque() }
                    events.addLast(Event(data, if (persist) System.currentTimeMillis() else null))
                    var changed = persist
                    while (events.size > MAX_PER_NAME) changed = events.removeFirst().savedAt != null || changed
                    if (changed) save()
                    onHold
                }
        listener?.invoke(name)
    }

    /** Returns the events held under [name], oldest first, and forgets them. */
    @Synchronized
    fun take(name: String): JSONArray {
        load()
        val events = held.remove(name) ?: return JSONArray()
        if (events.any { it.savedAt != null }) save()
        return JSONArray().apply { events.forEach { put(it.data) } }
    }

    /** Sets the callback run with the name of each event that arrives (the page then takes it). */
    @Synchronized
    fun setListener(listener: ((String) -> Unit)?) {
        onHold = listener
    }

    /** Reads the events an earlier process left, once. A file that can't be read is given up on. */
    private fun load() {
        val source = file
        if (loaded || source == null) return
        loaded = true
        if (!source.exists()) return
        val oldest = System.currentTimeMillis() - MAX_AGE_MS
        try {
            val saved = JSONObject(source.readText())
            for (name in saved.keys()) {
                val events = saved.getJSONArray(name)
                for (i in 0 until events.length()) {
                    val event = events.getJSONObject(i)
                    val at = event.getLong("at")
                    if (at >= oldest) held.getOrPut(name) { ArrayDeque() }.addLast(Event(event.getJSONObject("data"), at))
                }
            }
        } catch (e: Exception) {
            Log.w("Wefter", "Held events could not be read", e)
        }
    }

    /** Writes the persisted events, through a second file so a crash halfway leaves the old ones. */
    private fun save() {
        val target = file ?: return
        val saved = JSONObject()
        for ((name, events) in held) {
            val kept = events.filter { it.savedAt != null }
            if (kept.isEmpty()) continue
            saved.put(name, JSONArray().apply { kept.forEach { put(JSONObject().put("at", it.savedAt).put("data", it.data)) } })
        }
        try {
            if (saved.length() == 0) {
                target.delete()
                return
            }
            val next = File(target.path + ".new")
            next.writeText(saved.toString())
            if (!next.renameTo(target)) Log.w("Wefter", "Held events could not be saved")
        } catch (e: Exception) {
            Log.w("Wefter", "Held events could not be saved", e)
        }
    }
}
