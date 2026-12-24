// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RangeSlider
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
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ShareItem
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Never decode an untrusted full-resolution photo for a thumbnail or editor. */
internal fun decodeShareImage(file: File, maxEdge: Int): Bitmap {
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

internal fun cropShareImage(data: DraftItem, source: Bitmap, x: ClosedFloatingPointRange<Float>,
                            y: ClosedFloatingPointRange<Float>): DraftItem {
    val item = data.payload as ShareItem.Attachment
    val left = (x.start * source.width).toInt().coerceIn(0, source.width - 1)
    val top = (y.start * source.height).toInt().coerceIn(0, source.height - 1)
    val right = (x.endInclusive * source.width).toInt().coerceIn(left + 1, source.width)
    val bottom = (y.endInclusive * source.height).toInt().coerceIn(top + 1, source.height)
    val crop = Bitmap.createBitmap(source, left, top, right - left, bottom - top)
    val output = File(requireNotNull(data.file?.parentFile), UUID.randomUUID().toString())
    output.outputStream().use {
        check(crop.compress(Bitmap.CompressFormat.PNG, 100, it))
        it.fd.sync()
    }
    return DraftItem(item.copy(name = item.name.substringBeforeLast('.').take(246) + "-crop.png",
        mimeType = "image/png"), output, output.length())
}

internal fun rotateShareImage(source: Bitmap): Bitmap =
    Bitmap.createBitmap(source, 0, 0, source.width, source.height, Matrix().apply { setRotate(90f) }, true)

internal fun readShareCode(source: Bitmap): String {
    val pixels = IntArray(source.width * source.height)
    source.getPixels(pixels, 0, source.width, 0, 0, source.width, source.height)
    val image = RGBLuminanceSource(source.width, source.height, pixels)
    return QRCodeReader().decode(BinaryBitmap(HybridBinarizer(image))).text
}

@Composable
internal fun ImageReview(data: DraftItem, canAdd: Boolean, replace: (DraftItem) -> Unit, addQuote: (String) -> Unit) {
    val file = requireNotNull(data.file)
    val currentAddQuote by rememberUpdatedState(addQuote)
    val preview by produceState<Bitmap?>(null, file) {
        value = withContext(Dispatchers.IO) { runCatching { decodeShareImage(file, 360) }.getOrNull() }
    }
    var editing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    preview?.let {
        Image(it.asImageBitmap(), null, Modifier.fillMaxWidth().heightIn(max = 150.dp))
        Row {
            TextButton(onClick = { editing = true }, enabled = !busy) { Text(stringResource(R.string.share_crop)) }
            TextButton(onClick = {
                busy = true
                scope.launch {
                    val text = withContext(Dispatchers.IO) { runCatching { readShareCode(decodeShareImage(file, 1500)) }.getOrNull() }
                    if (text.isNullOrBlank()) error = R.string.share_no_qr
                    else { error = null; currentAddQuote(text) } // Inert text only. Never visit a scanned destination.
                    busy = false
                }
            }, enabled = !busy && canAdd) { Text(stringResource(R.string.share_qr)) }
        }
    }
    error?.let { Text(stringResource(it), color = OmTheme.colors.warning) }
    if (editing) {
        var rotated by remember(file) { mutableStateOf<Bitmap?>(null) }
        val source by produceState<Bitmap?>(null, file) {
            value = withContext(Dispatchers.IO) { runCatching { decodeShareImage(file, 2400) }.getOrNull() }
            if (value == null) { error = R.string.share_image_error; editing = false }
        }
        (rotated ?: source)?.let { image ->
            CropEditor(image, busy, onClose = { editing = false }, rotate = {
                busy = true
                scope.launch {
                    rotated = withContext(Dispatchers.Default) { rotateShareImage(image) }
                    busy = false
                }
            }) { x, y ->
                busy = true
                scope.launch {
                    val result = withContext(Dispatchers.IO) { runCatching { cropShareImage(data, image, x, y) }.getOrNull() }
                    if (result != null) replace(result) else error = R.string.share_image_error
                    busy = false
                    editing = false
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CropEditor(
    image: Bitmap,
    saving: Boolean,
    onClose: () -> Unit,
    rotate: () -> Unit,
    crop: (ClosedFloatingPointRange<Float>, ClosedFloatingPointRange<Float>) -> Unit,
) {
    var x by remember(image) { mutableStateOf(0f..1f) }
    var y by remember(image) { mutableStateOf(0f..1f) }
    AlertDialog(
        onDismissRequest = { if (!saving) onClose() },
        title = { Text(stringResource(R.string.share_crop)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.share_crop_hint), style = MaterialTheme.typography.bodySmall)
                Image(image.asImageBitmap(), null,
                    Modifier.heightIn(max = 260.dp).aspectRatio(image.width.toFloat() / image.height).drawWithContent {
                        drawContent()
                        val shade = Color.Black.copy(alpha = .68f)
                        val left = x.start * size.width
                        val right = x.endInclusive * size.width
                        val top = y.start * size.height
                        val bottom = y.endInclusive * size.height
                        drawRect(shade, size = Size(left, size.height))
                        drawRect(shade, Offset(right, 0f), Size(size.width - right, size.height))
                        drawRect(shade, Offset(left, 0f), Size(right - left, top))
                        drawRect(shade, Offset(left, bottom), Size(right - left, size.height - bottom))
                    })
                TextButton(onClick = rotate, enabled = !saving) { Text(stringResource(R.string.share_rotate)) }
                Text(stringResource(R.string.share_width))
                RangeSlider(x, onValueChange = { if (it.endInclusive > it.start) x = it }, enabled = !saving)
                Text(stringResource(R.string.share_height))
                RangeSlider(y, onValueChange = { if (it.endInclusive > it.start) y = it }, enabled = !saving)
            }
        },
        confirmButton = { TextButton(onClick = { crop(x, y) }, enabled = !saving) { Text(stringResource(R.string.share_apply)) } },
        dismissButton = { TextButton(onClick = onClose, enabled = !saving) { Text(stringResource(R.string.share_cancel)) } },
    )
}
