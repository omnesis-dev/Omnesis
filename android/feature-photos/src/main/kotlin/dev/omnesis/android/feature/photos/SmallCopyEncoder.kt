// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlin.math.max
import kotlin.math.roundToInt

/** A photo's small copy: an upright JPEG holding pixels only, no EXIF, location or other metadata. */
class SmallCopy(val jpeg: ByteArray, val width: Int, val height: Int)

/**
 * Makes [SmallCopy]s. The longest side is at most [MAX_SIDE] pixels and a
 * smaller picture keeps its size. The JPEG is encoded from the decoded pixels,
 * which is what leaves the original's metadata behind.
 */
object SmallCopyEncoder {
    const val MAX_SIDE = 768
    const val MAX_BYTES = 512 * 1024
    const val CONTENT_TYPE = "image/jpeg"
    private const val QUALITY = 70

    /** Null when the photo cannot be read or decoded: a file still in the cloud, a format this phone lacks. */
    fun encode(resolver: ContentResolver, uri: Uri): SmallCopy? {
        val decoded = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) decodeOriented(resolver, uri) else decodeThenOrient(resolver, uri)
        } catch (_: IOException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: SecurityException) {
            null
        } catch (_: OutOfMemoryError) {
            null
        } ?: return null
        return try {
            encode(decoded)
        } finally {
            decoded.recycle()
        }
    }

    /** Encodes an upright [bitmap], scaling it down and flattening transparency onto white first. */
    fun encode(bitmap: Bitmap): SmallCopy? {
        val (width, height) = fit(bitmap.width, bitmap.height)
        val flat = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        try {
            Canvas(flat).apply {
                drawColor(Color.WHITE)
                val scaled = if (bitmap.width == width && bitmap.height == height) bitmap else Bitmap.createScaledBitmap(bitmap, width, height, true)
                drawBitmap(scaled, 0f, 0f, null)
                if (scaled !== bitmap) scaled.recycle()
            }
            for (quality in listOf(QUALITY, 50, 30)) {
                val bytes = ByteArrayOutputStream().also { flat.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
                if (bytes.isNotEmpty() && bytes.size <= MAX_BYTES) return SmallCopy(bytes, width, height)
            }
            return null
        } finally {
            flat.recycle()
        }
    }

    /** [width] by [height] scaled so the longest side is at most [MAX_SIDE], never up. */
    fun fit(width: Int, height: Int): Pair<Int, Int> {
        val longest = max(width, height)
        if (longest <= MAX_SIDE) return width to height
        val scale = MAX_SIDE.toDouble() / longest
        return max(1, (width * scale).roundToInt()) to max(1, (height * scale).roundToInt())
    }

    /** `ImageDecoder` reports and returns the picture upright, and scales while decoding. */
    @androidx.annotation.RequiresApi(Build.VERSION_CODES.P)
    private fun decodeOriented(resolver: ContentResolver, uri: Uri): Bitmap =
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
            val (width, height) = fit(info.size.width, info.size.height)
            decoder.setTargetSize(width, height)
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
        }

    /** `BitmapFactory` ignores EXIF orientation, so it is read and applied here. */
    internal fun decodeThenOrient(resolver: ContentResolver, uri: Uri): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_SIDE) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        val raw = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) } ?: return null
        val orientation = resolver.openInputStream(uri)?.use {
            ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        } ?: ExifInterface.ORIENTATION_NORMAL
        val upright = uprightMatrix(orientation) ?: return raw
        return Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, upright, true).also { if (it !== raw) raw.recycle() }
    }

    private fun uprightMatrix(orientation: Int): Matrix? = when (orientation) {
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> Matrix().apply { setScale(-1f, 1f) }
        ExifInterface.ORIENTATION_ROTATE_180 -> Matrix().apply { setRotate(180f) }
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> Matrix().apply { setScale(1f, -1f) }
        ExifInterface.ORIENTATION_TRANSPOSE -> Matrix().apply { setRotate(90f); postScale(-1f, 1f) }
        ExifInterface.ORIENTATION_ROTATE_90 -> Matrix().apply { setRotate(90f) }
        ExifInterface.ORIENTATION_TRANSVERSE -> Matrix().apply { setRotate(-90f); postScale(-1f, 1f) }
        ExifInterface.ORIENTATION_ROTATE_270 -> Matrix().apply { setRotate(-90f) }
        else -> null
    }
}
