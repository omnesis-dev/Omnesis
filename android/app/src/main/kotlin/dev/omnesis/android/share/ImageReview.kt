// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.multi.qrcode.QRCodeMultiReader
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Apply the same orientation to the bounded preview, QR reader and metadata-free OCR copy. */
internal fun decodeShareImage(data: DraftItem, maxEdge: Int): Bitmap {
    val file = requireNotNull(data.file)
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, options)
    require(options.outWidth in 1..65536 && options.outHeight in 1..65536)
    options.inJustDecodeBounds = false
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > maxEdge) {
        options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
    }
    val source = requireNotNull(BitmapFactory.decodeFile(file.path, options))
    val angle = runCatching { ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) }.getOrDefault(1)
    val matrix = Matrix().apply {
        when (angle) {
            2 -> setScale(-1f, 1f)
            3 -> setRotate(180f)
            4 -> setScale(1f, -1f)
            5 -> { setRotate(90f); postScale(-1f, 1f) }
            6 -> setRotate(90f)
            7 -> { setRotate(-90f); postScale(-1f, 1f) }
            8 -> setRotate(-90f)
        }
    }
    return Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
}

/** A scanned address stays literal text attached to the image. Never make it a Link. */
internal fun imageCodes(source: Bitmap): List<String> {
    val scale = minOf(1f, 1500f / maxOf(source.width, source.height))
    val bitmap = Bitmap.createScaledBitmap(source, maxOf(1, (source.width * scale).toInt()),
        maxOf(1, (source.height * scale).toInt()), false)
    return try {
        val pixels = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        val image = RGBLuminanceSource(bitmap.width, bitmap.height, pixels)
        val codes = QRCodeMultiReader().decodeMultiple(BinaryBitmap(HybridBinarizer(image)))
        codes.mapNotNull { it.text?.trim()?.takeIf { value -> value.length in 1..2048 } }.distinct().take(8)
    } catch (_: Exception) {
        emptyList()
    } finally {
        if (bitmap !== source) bitmap.recycle()
    }
}

@Composable
internal fun ImageReview(data: DraftItem) {
    val preview by produceState<Bitmap?>(null, data.file) {
        value = withContext(Dispatchers.IO) { runCatching { decodeShareImage(data, 720) }.getOrNull() }
    }
    preview?.let {
        Image(it.asImageBitmap(), null, Modifier.fillMaxWidth().height(150.dp).testTag("share.preview"))
    }
}
