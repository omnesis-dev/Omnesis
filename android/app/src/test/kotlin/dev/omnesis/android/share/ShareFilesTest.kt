// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.ComponentName
import android.content.Intent
import android.graphics.Bitmap
import dev.omnesis.android.transport.dto.ShareItem
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class ShareFilesTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun intentAndProviderCannotPromoteUnsupportedFormatsThroughFallbacks() {
        val app = RuntimeEnvironment.getApplication()
        val receiver = ComponentName(app, ShareActivity::class.java)
        for (type in listOf("video/mp4", "video/quicktime", "image/x-adobe-dng", "image/x-nikon-nef", "application/zip")) {
            val intent = Intent(Intent.ACTION_SEND).setType(type).setPackage(app.packageName)
            assertNotEquals(type, receiver, intent.resolveActivity(app.packageManager))
            assertNull(sharedMime(type, "photo.jpg", "image/jpeg"))
        }
        for (name in listOf("image.DNG", "image.NEF", "image.CR3", "video.mov", "video.mp4", "file.zip", "file.exe")) {
            assertNull(sharedMime("image/jpeg", name, "image/jpeg"))
            assertNull(sharedMime("application/octet-stream", name, "text/plain"))
        }
        assertEquals("text/plain", sharedMime("application/octet-stream", "drawing.py", "*/*"))
        assertEquals("text/plain", sharedMime("application/javascript", "drawing.js", "text/plain"))
        assertEquals("text/vcard", sharedMime("text/x-vcard", "card.vcf", "*/*"))
        assertEquals("audio/flac", supportedMime("audio/x-flac"))
        assertEquals("audio/mp4", supportedMime("audio/mp4"))
    }

    @Test fun mixedTrackContainersFailClosedEvenIfAudioComesFirst() {
        assertTrue(audioTracksOnly(listOf("audio/mp4a-latm")))
        assertFalse(audioTracksOnly(listOf("audio/mp4a-latm", "video/avc")))
        assertFalse(audioTracksOnly(listOf(null)))
        assertFalse(audioTracksOnly(emptyList()))
        assertEquals("text/vcard", sharedMime("text/plain", "contacts.vcf", "*/*"))
        assertEquals("text/plain", sharedMime(null, "example.ts", "*/*"))
        assertEquals("text/markdown", sharedMime("text/x-markdown", "notes.md", "*/*"))
    }

    @Test fun binaryDisguisedAsTextAudioPdfOrImageIsRejected() {
        val file = temp.newFile()
        val bad = listOf("\u0000\u0000\u0000 ftypisom", "II*\u0000\u0008\u0000", "RIFF\u0000\u0000\u0000\u0000AVI ", "PK\u0003\u0004")
        for (header in bad) {
            file.writeText(header)
            for (mime in listOf("text/plain", "text/vcard", "application/pdf", "image/jpeg", "audio/mp4")) {
                assertFalse(mime, validShareFile(ShareItem.Attachment("item", mime), file, false))
            }
        }
    }

    @Test fun ordinaryTextAndDocumentTypesStayEligible() {
        val file = temp.newFile()
        file.writeText("A line\n    another line")
        for (mime in listOf("text/plain", "text/csv", "text/markdown", "application/json",
            "text/vcard", "text/calendar", "text/html", "message/rfc822")) {
            assertTrue(mime, validShareFile(ShareItem.Attachment("item", mime), file, false))
        }
        file.writeText("%PDF-1.7\n")
        assertTrue(validShareFile(ShareItem.Attachment("guide.pdf", "application/pdf"), file, true))
        file.writeText("{\\rtf1 text}")
        assertTrue(validShareFile(ShareItem.Attachment("guide.rtf", "application/rtf"), file, true))
    }

    @Test fun onlyDocumentAndPassContainersReachExtraction() {
        val file = temp.newFile()
        fun zip(vararg entries: String) = ZipOutputStream(file.outputStream()).use { archive ->
            entries.forEach { name -> archive.putNextEntry(ZipEntry(name)); archive.write(65); archive.closeEntry() }
        }
        val document = ShareItem.Attachment("plan.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        assertEquals(document.mimeType, sharedMime("application/zip", "plan.docx", "*/*"))
        assertEquals("application/vnd.apple.pkpass", sharedMime("application/zip", "ticket.pkpass", "*/*"))
        assertNull(sharedMime("application/zip", "file.zip", "*/*"))
        assertNull(sharedMime("video/mp2t", "file.ts", "*/*"))
        zip("misc")
        assertFalse(validShareFile(document, file, true))
        zip("word/document.xml", "[Content_Types].xml")
        assertTrue(validShareFile(document, file, true))
        zip("pass.json", "manifest.json")
        assertTrue(validShareFile(ShareItem.Attachment("pass.pkpass", "application/vnd.apple.pkpass"), file, true))
    }

    @Test fun oldImageManifestCannotRetainPixels() {
        val file = temp.newFile()
        val source = Bitmap.createBitmap(100, 80, Bitmap.Config.ARGB_8888)
        file.outputStream().use { assertTrue(source.compress(Bitmap.CompressFormat.JPEG, 90, it)) }
        val item = ShareItem.Attachment("photo.jpg", "image/jpeg")
        assertTrue(validShareFile(item, file, false))
        assertTrue(validShareFile(item, file, true))
        assertFalse(validShareFile(item.copy(keepOriginal = true), file, true))
        assertFalse(validShareFile(item.copy(name = "photo.dng"), file, false))
    }
}
