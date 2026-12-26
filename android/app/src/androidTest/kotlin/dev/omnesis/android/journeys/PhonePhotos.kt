// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import androidx.exifinterface.media.ExifInterface
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import java.io.File

/**
 * Photos in the phone's own library, invented by the test. They are put there and
 * removed by the shell, not by the app: Android shows an app its own pictures
 * whatever the permissions, and hides the location in everyone else's.
 */
class PhonePhotos(private val device: UiDevice) {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val run = System.currentTimeMillis()
    private val added = mutableListOf<String>()

    /** The MediaStore ids of the pictures added here and still in the library. */
    val ids: Set<String> get() = added.toSet()

    /** Every picture shows [CORNERS] when it is the right way up, clockwise from the top left. */
    fun jpeg(uprightWidth: Int, uprightHeight: Int): ByteArray = file(uprightWidth, uprightHeight, Matrix()).readBytes()

    /** A picture taken with the phone turned: stored on its side, with the turn and the place it was taken in its EXIF. */
    fun turnedJpegWithLocation(uprightWidth: Int, uprightHeight: Int): ByteArray {
        val onItsSide = Matrix().apply {
            postRotate(-90f)
            postTranslate(0f, uprightWidth.toFloat())
        }
        val file = file(uprightHeight, uprightWidth, onItsSide, uprightWidth, uprightHeight)
        ExifInterface(file).apply {
            setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString())
            setAttribute(ExifInterface.TAG_MAKE, "Example")
            setLatLong(12.5, -34.25)
            saveAttributes()
        }
        return file.readBytes()
    }

    /**
     * The same picture as an iPhone would save it: 900 by 1200 upright, stored on its side in
     * HEIC, with the turn given twice, by the container and by EXIF, and a location.
     */
    fun turnedHeic(): ByteArray = instrumentation.context.assets.open("turned.heic").use { it.readBytes() }

    /** Adds a picture to the library and returns its MediaStore id. */
    fun add(name: String, bytes: ByteArray): String {
        val fileName = "journey-$run-$name"
        val staged = File(checkNotNull(instrumentation.targetContext.getExternalFilesDir(null)), fileName)
        staged.writeBytes(bytes)
        val path = "$DIRECTORY/$fileName"
        shell("mkdir -p $DIRECTORY")
        shell("cp ${staged.path} $path")
        staged.delete()
        val scanned = shell("content call --uri content://media --method scan_file --arg $path")
        val row = shell("content query --uri $LIBRARY --projection _id --where _display_name='$fileName'")
        val id = checkNotNull(Regex("_id=(\\d+)").find(row)?.groupValues?.get(1)) { "MediaStore did not take $path: $scanned / $row" }
        // Android 14 leaves a file the shell copied in marked as still being written, and shows such a file to nobody else.
        shell("content update --uri $LIBRARY/$id --bind is_pending:i:0")
        val state = shell("content query --uri $LIBRARY/$id --projection is_pending")
        check("is_pending=0" in state) { "MediaStore still hides $path: $state" }
        added += id
        return id
    }

    fun delete(id: String) {
        shell("content delete --uri $LIBRARY/$id")
        added -= id
    }

    fun deleteAll() = added.toList().forEach(::delete)

    private fun file(width: Int, height: Int, turn: Matrix, uprightWidth: Int = width, uprightHeight: Int = height): File {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap).apply { setMatrix(turn) }
        val middleX = uprightWidth / 2f
        val middleY = uprightHeight / 2f
        CORNERS.forEachIndexed { corner, color ->
            val left = if (corner == 0 || corner == 3) 0f else middleX
            val top = if (corner < 2) 0f else middleY
            canvas.drawRect(left, top, left + middleX, top + middleY, Paint().apply { this.color = color })
        }
        val file = File.createTempFile("photo", ".jpg", instrumentation.targetContext.cacheDir)
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
        bitmap.recycle()
        return file
    }

    private fun shell(command: String): String = device.executeShellCommand(command)

    companion object {
        /** Red, green, yellow, blue: the corners of every picture here, clockwise from the top left. */
        val CORNERS = listOf(Color.rgb(220, 40, 40), Color.rgb(40, 170, 60), Color.rgb(240, 200, 40), Color.rgb(40, 80, 220))

        private const val DIRECTORY = "/sdcard/Pictures/OmnesisJourney"
        private const val LIBRARY = "content://media/external/images/media"
    }
}
