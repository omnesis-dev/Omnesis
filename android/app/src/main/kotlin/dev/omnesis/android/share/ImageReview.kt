// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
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
        postRotate(90f * data.quarterTurns)
    }
    return Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
}

internal fun readShareCode(source: Bitmap): String {
    val pixels = IntArray(source.width * source.height)
    source.getPixels(pixels, 0, source.width, 0, 0, source.width, source.height)
    val image = RGBLuminanceSource(source.width, source.height, pixels)
    return QRCodeReader().decode(BinaryBitmap(HybridBinarizer(image))).text
}

@Composable
internal fun ImageReview(data: DraftItem, enabled: Boolean, canAdd: Boolean, replace: (DraftItem) -> Unit, addQuote: (String) -> Unit) {
    val currentAddQuote by rememberUpdatedState(addQuote)
    val preview by produceState<Bitmap?>(null, data.file, data.quarterTurns) {
        value = withContext(Dispatchers.IO) { runCatching { decodeShareImage(data, 720) }.getOrNull() }
    }
    var error by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    preview?.let {
        Image(it.asImageBitmap(), null, Modifier.fillMaxWidth().height(150.dp))
        Row {
            TextButton(onClick = {
                replace(data.copy(quarterTurns = (data.quarterTurns + 1) % 4))
            }, enabled = enabled && !busy) { Text(stringResource(R.string.share_rotate)) }
            TextButton(onClick = {
                busy = true
                scope.launch {
                    val text = withContext(Dispatchers.IO) { runCatching { readShareCode(decodeShareImage(data, 1500)) }.getOrNull() }
                    if (text.isNullOrBlank()) error = R.string.share_no_qr
                    else { error = null; currentAddQuote(text) } // Inert text only. Never visit a scanned destination.
                    busy = false
                }
            }, enabled = enabled && !busy && canAdd) { Text(stringResource(R.string.share_qr)) }
        }
    }
    error?.let { Text(stringResource(it), color = OmTheme.colors.warning) }
}
