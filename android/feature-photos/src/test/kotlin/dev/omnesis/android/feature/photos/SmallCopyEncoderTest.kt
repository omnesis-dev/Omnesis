// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import androidx.test.core.app.ApplicationProvider
import java.io.ByteArrayInputStream
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class SmallCopyEncoderTest {
    private val context = ApplicationProvider.getApplicationContext<android.app.Application>()

    /** Red on the left half, blue on the right. */
    private fun twoColours(width: Int, height: Int): Bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also {
        val canvas = Canvas(it)
        canvas.drawColor(Color.RED)
        canvas.drawRect(width / 2f, 0f, width.toFloat(), height.toFloat(), Paint().apply { color = Color.BLUE })
    }

    private fun file(bitmap: Bitmap, orientation: Int? = null): Uri {
        val file = File.createTempFile("photo", ".jpg", context.cacheDir)
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 95, it) }
        if (orientation != null) {
            ExifInterface(file).apply {
                setAttribute(ExifInterface.TAG_ORIENTATION, orientation.toString())
                setLatLong(12.5, 34.5)
                setAttribute(ExifInterface.TAG_MODEL, "Example Phone")
                saveAttributes()
            }
        }
        return Uri.fromFile(file)
    }

    private fun decode(copy: SmallCopy) = BitmapFactory.decodeByteArray(copy.jpeg, 0, copy.jpeg.size)

    @Test
    fun the_longest_side_is_capped_and_a_small_picture_keeps_its_size() {
        assertEquals(768 to 576, SmallCopyEncoder.fit(4032, 3024))
        assertEquals(576 to 768, SmallCopyEncoder.fit(3024, 4032))
        assertEquals(320 to 200, SmallCopyEncoder.fit(320, 200))
        assertEquals(768 to 1, SmallCopyEncoder.fit(20000, 10))
    }

    @Test
    fun a_copy_is_a_small_jpeg_of_the_reported_size() {
        val copy = SmallCopyEncoder.encode(twoColours(1600, 1200))!!
        assertEquals(768 to 576, copy.width to copy.height)
        assertEquals(0xFF.toByte(), copy.jpeg[0])
        assertEquals(0xD8.toByte(), copy.jpeg[1])
        assertTrue(copy.jpeg.size <= SmallCopyEncoder.MAX_BYTES)
        assertEquals(768, decode(copy).width)
    }

    @Test
    fun a_sideways_photo_comes_out_upright_and_without_its_metadata() {
        val uri = file(twoColours(400, 200), ExifInterface.ORIENTATION_ROTATE_90)
        val upright = SmallCopyEncoder.decodeThenOrient(context.contentResolver, uri)!!
        val copy = SmallCopyEncoder.encode(upright)!!
        assertEquals(200 to 400, copy.width to copy.height)
        val pixels = decode(copy)
        // Turned a quarter clockwise, the left half is on top.
        assertTrue(Color.red(pixels.getPixel(100, 60)) > 200)
        assertTrue(Color.blue(pixels.getPixel(100, 340)) > 200)
        val exif = ExifInterface(ByteArrayInputStream(copy.jpeg))
        assertNull(exif.latLong)
        assertNull(exif.getAttribute(ExifInterface.TAG_MODEL))
    }

    @Test
    fun transparency_becomes_white() {
        val copy = SmallCopyEncoder.encode(Bitmap.createBitmap(40, 40, Bitmap.Config.ARGB_8888))!!
        assertTrue(Color.green(decode(copy).getPixel(20, 20)) > 250)
    }

    @Test
    fun a_file_that_is_no_picture_has_no_copy() {
        val file = File.createTempFile("photo", ".jpg", context.cacheDir).apply { writeText("not a picture") }
        assertNull(SmallCopyEncoder.encode(context.contentResolver, Uri.fromFile(file)))
        assertNull(SmallCopyEncoder.encode(context.contentResolver, Uri.fromFile(File(context.cacheDir, "missing.jpg"))))
    }
}
