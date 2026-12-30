package dev.wefter.bridge

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File

/**
 * Lets plugins hand files to other apps (a share sheet, a camera app, a PDF viewer) through the shell's
 * WefterFileProvider, so they don't have to declare a provider of their own in plugin.json.
 *
 * Put the file in [sharedDir], then pass [uriFor] to the other app, with
 * Intent.FLAG_GRANT_READ_URI_PERMISSION (or WRITE) so it may open it. The folder is in the app's cache, so
 * Android may clear it when space runs low: write the file just before sharing it.
 */
object WefterFiles {
    /** The provider's authority, as declared in AndroidManifest.xml. */
    fun authority(context: Context): String = "${context.packageName}.wefter.files"

    /** The folder whose files [uriFor] can share, created if it doesn't exist yet. */
    fun sharedDir(context: Context): File = File(context.cacheDir, "wefter-shared").apply { mkdirs() }

    /**
     * A content:// URI other apps can open for [file].
     *
     * @throws IllegalArgumentException When [file] is not inside [sharedDir] (or the camera capture
     *   folder), since the provider only serves the folders listed in res/xml/wefter_file_paths.xml.
     */
    fun uriFor(context: Context, file: File): Uri = FileProvider.getUriForFile(context, authority(context), file)
}
