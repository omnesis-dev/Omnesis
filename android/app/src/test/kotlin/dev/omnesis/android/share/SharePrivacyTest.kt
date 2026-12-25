// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.graphics.Bitmap
import android.media.ExifInterface
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import dev.omnesis.android.transport.dto.ShareItem
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class SharePrivacyTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun contactSelectionRebuildsWithoutPrivateNotesOrPhoto() {
        val fields = contactFields("BEGIN:VCARD\r\nFN:Maya Reeves\r\nEMAIL:maya@example.com\r\nNOTE:omit\r\nPHOTO:omit\r\nEND:VCARD")
        assertEquals(2, fields.size)
        val safe = contactFile(fields)
        assertTrue(safe.contains("FN:Maya Reeves"))
        assertFalse(safe.contains("EMAIL"))
        assertFalse(safe.contains("omit"))
        assertTrue(contactFile(fields.map { it.copy(selected = true) }).contains("EMAIL:maya@example.com"))
        assertTrue(runCatching { contactFile(fields.map { it.copy(selected = false) }) }.isFailure)
    }

    @Test fun rotationMatchesPreviewAndOcrCopyNeverContainsTheOriginalExif() {
        val file = temp.newFile()
        val source = Bitmap.createBitmap(220, 100, Bitmap.Config.ARGB_8888)
        source.eraseColor(android.graphics.Color.GREEN)
        file.outputStream().use { assertTrue(source.compress(Bitmap.CompressFormat.JPEG, 95, it)) }
        ExifInterface(file.path).apply { setAttribute(ExifInterface.TAG_MAKE, "Example"); saveAttributes() }
        val item = DraftItem(ShareItem.Attachment("image.jpg", "image/jpeg"), file, file.length())
        val rotated = item.copy(quarterTurns = 1)
        val preview = decodeShareImage(rotated, 360)
        assertEquals(100, preview.width)
        assertEquals(220, preview.height)
        val washed = preparePrivateCopy(rotated)
        val uploaded = decodeShareImage(washed, 3200)
        assertEquals(preview.width, uploaded.width)
        assertEquals(preview.height, uploaded.height)
        assertNotEquals(file, washed.file)
        assertNull(ExifInterface(washed.file!!.path).getAttribute(ExifInterface.TAG_MAKE))
        assertEquals("Example", ExifInterface(file.path).getAttribute(ExifInterface.TAG_MAKE))
        val stale = preparePrivateCopy(item.copy(payload = (item.payload as ShareItem.Attachment).copy(keepOriginal = true)))
        assertNotEquals(file, stale.file)
        assertFalse((stale.payload as ShareItem.Attachment).keepOriginal)
    }

    @Test fun qrCodeYieldsLiteralTextOnly() {
        val text = "https://example.org/venue"
        val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 192, 192)
        val pixels = IntArray(192 * 192) { if (matrix[it % 192, it / 192]) android.graphics.Color.BLACK else android.graphics.Color.WHITE }
        assertEquals(text, readShareCode(Bitmap.createBitmap(pixels, 192, 192, Bitmap.Config.ARGB_8888)))
    }
}
