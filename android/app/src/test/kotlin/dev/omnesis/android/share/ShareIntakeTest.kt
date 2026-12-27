// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.ClipData
import android.content.ComponentName
import android.content.ContextWrapper
import android.content.pm.PackageManager
import android.content.Intent
import android.net.Uri
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareReceipt
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ShareIntakeTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun plainLinkKeepsTimestampAndSubjectWithoutDuplicateQuote() {
        val url = "https://example.com/video?t=83#anchor"
        val intent = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, url)
            .putExtra(Intent.EXTRA_SUBJECT, "Working with light")
        intent.clipData = ClipData.newPlainText("Video", url)
        val result = extractText(incoming(intent), LinkDepth.METADATA)
        assertEquals(ShareItem.Link(url, LinkDepth.METADATA, "Working with light"), result.items.single().payload)
    }

    @Test fun formattedSelectionsRenderAsInertTextAndCodeKeepsIndentation() {
        val send = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_HTML_TEXT,
            """<b>Quote</b> <a href="https://example.org/">details</a>""")
        val result = extractText(incoming(send), LinkDepth.FULL)
        assertEquals(ShareItem.Quote("Quote details"), result.items.single().payload)
        send.putExtra(Intent.EXTRA_TEXT, "    return 1")
        assertEquals(listOf("    return 1"), incoming(send).text)
    }

    @Test fun surroundingWordsStayExternalAndAllLinksRespectOptOut() {
        val paragraph = "Look at (https://example.com/a), then https://example.org/b."
        val result = extractText(incoming(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, paragraph)), LinkDepth.OFF)
        assertEquals(listOf(ShareItem.Quote(paragraph), ShareItem.Link("https://example.com/a", LinkDepth.OFF),
            ShareItem.Link("https://example.org/b", LinkDepth.OFF)), result.items.map { it.payload })
    }

    @Test fun multipleStreamsKeepOrderAndDuplicatesFromClipAreIgnored() {
        val one = Uri.parse("content://example/one")
        val two = Uri.parse("content://example/two")
        val intent = Intent(Intent.ACTION_SEND_MULTIPLE).putParcelableArrayListExtra(Intent.EXTRA_STREAM, arrayListOf(one, two))
        intent.clipData = ClipData.newRawUri("", two).apply { addItem(ClipData.Item(Uri.parse("file:///private"))) }
        val value = incoming(intent)
        assertEquals(listOf(one, two), value.streams)
        assertEquals(1, value.skipped)
        assertTrue(runCatching { incoming(Intent(Intent.ACTION_VIEW, one)) }.isFailure)
    }

    @Test fun revokedOrMissingGrantPreservesOtherItems() = runTest {
        val intent = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, Uri.parse("content://example/one"))
            .putExtra(Intent.EXTRA_TEXT, "Separate quote")
        val result = importShare(RuntimeEnvironment.getApplication(), intent, temp.root, LinkDepth.OFF)
        assertEquals(1, result.skipped)
        assertEquals(ShareItem.Quote("Separate quote"), result.items.single().payload)
        assertTrue(temp.root.listFiles()!!.isEmpty())
    }

    @Test fun boundedCopiesRejectEmptyAndOversizeStreamsWithoutTrustingSize() = runTest {
        val file = temp.newFile()
        assertTrue(runCatching { copyBounded(byteArrayOf().inputStream(), file, 4) }.isFailure)
        assertTrue(runCatching { copyBounded(ByteArray(5).inputStream(), file, 4) }.isFailure)
        assertEquals(4L, copyBounded(ByteArray(4).inputStream(), file, 4))
        assertEquals("text/vcard", supportedMime("text/x-vcard"))
        assertNull(supportedMime("image/*"))
        assertNull(supportedMime("image/png\r\nheader"))
        assertNull(supportedMime("application/octet-stream"))
        assertEquals("safe.png", safeName("/safe\u202e.png", "fallback"))
    }

    @Test fun overflowIsReportedAndNeverSilentlyAddedToTheManifest() {
        val text = (1..18).joinToString(" ") { "https://example.com/$it" }
        val items = extractText(incoming(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, text)), LinkDepth.OFF)
        assertEquals(MAX_ITEMS, items.items.size)
        assertTrue(items.skipped > 0)
    }

    @Test fun manifestResolvesSingleAndMultipleSharesWithoutTakingOrdinaryLinks() {
        val app = RuntimeEnvironment.getApplication()
        val receiver = ComponentName(app, ShareActivity::class.java)
        for (type in listOf("text/plain", "image/png", "application/pdf", "text/vcard", "audio/mpeg")) {
            for (action in listOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) {
                val share = Intent(action).setType(type).setPackage(app.packageName)
                assertEquals(type, receiver, share.resolveActivity(app.packageManager))
            }
        }
        val view = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")).setPackage(app.packageName)
        assertNotEquals(receiver, view.resolveActivity(app.packageManager))
    }

    @Test fun genericMixedBatchSkipsDisguisedBinaryAndRetainsTheGoodSibling() = runTest {
        val app = RuntimeEnvironment.getApplication()
        val context = object : ContextWrapper(app) {
            override fun checkUriPermission(uri: Uri, pid: Int, uid: Int, modeFlags: Int) = PackageManager.PERMISSION_GRANTED
        }
        val streams = arrayListOf(Uri.parse("content://example.org/1"), Uri.parse("content://example.org/2"))
        shadowOf(app.contentResolver).registerInputStream(streams[0], byteArrayOf(0, 0, 0, 24, 102, 116, 121, 112).inputStream())
        shadowOf(app.contentResolver).registerInputStream(streams[1], "A line of text".byteInputStream())
        val intent = Intent(Intent.ACTION_SEND_MULTIPLE).setType("text/plain").putParcelableArrayListExtra(Intent.EXTRA_STREAM, streams)
        val result = importShare(context, intent, temp.root, LinkDepth.FULL)
        assertEquals(1, result.skipped)
        assertEquals("A line of text", result.items.single().file!!.readText())
        assertEquals(1, temp.root.listFiles()!!.size)
    }

    @Test fun actualGrantedStreamsAreStagedOnceAndSurviveGrantExpiry() = runTest {
        val app = RuntimeEnvironment.getApplication()
        var granted = true
        var checks = 0
        val context = object : ContextWrapper(app) {
            override fun checkUriPermission(uri: Uri, pid: Int, uid: Int, modeFlags: Int): Int {
                assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, modeFlags)
                checks++
                return if (granted) PackageManager.PERMISSION_GRANTED else PackageManager.PERMISSION_DENIED
            }
        }
        val uri = Uri.parse("content://example.org/drawing")
        shadowOf(app.contentResolver).registerInputStream(uri, "Plan detail".byteInputStream())
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri)
        send.clipData = ClipData.newRawUri("attachment", uri)
        var uploaded: String? = null
        val target = Destination("first", "Studio", true, { true }) { note, files ->
            assertEquals(listOf(0), files.keys.toList())
            uploaded = files.getValue(0).readText()
            ShareReceipt(note.id, "pending")
        }
        fun outbox() = ShareOutbox(temp.root, { target }, {})
        val store = outbox()
        val dir = store.newDraft()
        val draft = importShare(context, send, dir, LinkDepth.OFF)
        assertEquals(0, draft.skipped)
        assertEquals("Plan detail", draft.items.single().file!!.readText())
        assertFalse(draft.items.single().file!!.path.contains("drawing"))
        // A temporary grant may be gone by the time WorkManager retries after process death.
        granted = false
        shadowOf(app.contentResolver).registerInputStream(uri, "Changed at source".byteInputStream())
        store.save(dir, target.key, draft.items, "")
        val restarted = outbox()
        restarted.recover()
        assertFalse(restarted.deliver(dir.name))
        assertEquals("Plan detail", uploaded)
        assertEquals(1, checks)
        assertTrue(restarted.waiting.value.isEmpty())
    }

    @Test fun possibleSecretsDefaultToNoNetworkAndUrlCredentialsStayInert() {
        val link = "https://example.com/reset?token=fictional"
        val intent = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, link)
        assertEquals(LinkDepth.OFF, (extractText(incoming(intent), LinkDepth.FULL).items.single().payload as ShareItem.Link).enrich)
        intent.putExtra(Intent.EXTRA_TEXT, "https://user:pass@example.org/test")
        assertTrue(extractText(incoming(intent), LinkDepth.FULL).items.single().payload is ShareItem.Quote)
    }
}
