package dev.wefter.bridge

import android.app.Application
import android.content.res.Configuration

/**
 * The app's process-wide entry point, created before any screen, and also when Android starts the app for
 * a push, a background job or a broadcast with no screen at all.
 *
 * It calls the app lifecycle hooks plugins declare in their companion object (`onApplicationCreate`,
 * `onTrimMemory`, `onConfigurationChanged`), through [GeneratedRegistry], in `wefter.config.json` plugin
 * order. A hook that throws is logged with the plugin's name and doesn't stop the other plugins' hooks.
 */
class WefterApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        EventInbox.open(this)
        GeneratedRegistry.onApplicationCreate(this)
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        GeneratedRegistry.onTrimMemory(this, level)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        GeneratedRegistry.onConfigurationChanged(this, newConfig)
    }
}

