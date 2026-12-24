// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.R
import dev.omnesis.android.share.ContactField
import dev.omnesis.android.share.DraftItem
import dev.omnesis.android.share.Hold
import dev.omnesis.android.share.ShareComposer
import dev.omnesis.android.share.ShareDraft
import dev.omnesis.android.share.ShareOptions
import dev.omnesis.android.share.ShareReceiptContent
import dev.omnesis.android.share.ShareSettingsContent
import dev.omnesis.android.share.WaitingShare
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareReceipt
import dev.omnesis.android.transport.dto.ShareResult
import java.util.TimeZone
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ShareScreenshotTest {
    private lateinit var originalZone: TimeZone
    @Before fun pinTimeZone() { originalZone = TimeZone.getDefault(); TimeZone.setDefault(TimeZone.getTimeZone("UTC")) }
    @After fun restoreTimeZone() { TimeZone.setDefault(originalZone) }

    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        val mode = if (dark) "dark" else "light"
        captureRoboImage(filePath = "src/test/roborazzi/share_${name}_$mode.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize()) { content() } }
            }
        }
    }

    private val link = ShareItem.Link("https://example.com/workshop?t=83", LinkDepth.FULL, "Working with natural light")
    private val guide = ShareItem.Attachment("Workshop guide.pdf", "application/pdf")
    private fun compose(name: String, dark: Boolean, draft: ShareDraft) = capture(name, dark) {
        ShareComposer(draft, {}, {}, {})
    }

    private fun link(dark: Boolean) = compose("link", dark,
        ShareDraft("Studio", false, listOf(DraftItem(link)), note = "Try the window lighting setup at 1:23."))
    private fun files(dark: Boolean) = compose("files", dark, ShareDraft("Studio", false, listOf(
        DraftItem(guide.copy(keepOriginal = true), size = 784000),
        DraftItem(ShareItem.Attachment("Exhibit schedule.png", "image/png"), size = 216000)),
        note = "Check which workshops run on Sunday."))
    private fun settings(dark: Boolean) = capture("settings", dark) {
        Column(Modifier.padding(20.dp)) {
            ShareSettingsContent(ShareOptions(), listOf(
                WaitingShare("a", "2026-03-01T11:00:00Z", 2, Hold.UPDATE),
            ), {}, {}, {})
        }
    }
    private fun receipt(dark: Boolean) = capture("receipt", dark) {
        Column(Modifier.padding(20.dp)) {
            ShareReceiptContent(ShareReceipt("note", "partial", listOf(
                ShareResult("url", "Working with natural light", "ready",
                    "1:23 · Place a reflector opposite the window to soften the shadows.", url = link.url),
                ShareResult("file", guide.name, "ready", "Sunday · Studio 2 · Portrait lighting at 10 am.",
                    hasOriginal = true, mimeType = guide.mimeType),
                ShareResult("file", "Gallery photo.png", "no-text"),
            )), false, false, {}, {}, { _, _ -> })
        }
    }
    private fun details(dark: Boolean) = compose("context", dark, ShareDraft("Studio", false, listOf(
        DraftItem(link.copy(offsetSeconds = 83), details = true, offset = "1:23"),
    )))
    private fun audio(dark: Boolean) = compose("audio", dark, ShareDraft("Studio", false, listOf(
        DraftItem(ShareItem.Attachment("Workshop.m4a", "audio/x-m4a", transcribe = true), size = 6_250_000),
    ), note = "Remember the equipment list."))
    private fun contact(dark: Boolean) = compose("contact", dark, ShareDraft("Studio", false, listOf(
        DraftItem(ShareItem.Attachment("Workshop contact.vcf", "text/vcard"), size = 256, contacts = listOf(
            ContactField(1, "FN", "Maya Reeves", true),
            ContactField(1, "EMAIL", "maya@example.org", false),
            ContactField(1, "ORG", "Studio Northstar", true),
        )),
    ), note = "Ask about the next workshop."))

    @Test fun contextLight() = details(false)
    @Test fun contextDark() = details(true)
    @Test fun audioLight() = audio(false)
    @Test fun audioDark() = audio(true)
    @Test fun contactLight() = contact(false)
    @Test fun contactDark() = contact(true)
    @Test fun linkLight() = link(false)
    @Test fun linkDark() = link(true)
    @Test fun filesLight() = files(false)
    @Test fun filesDark() = files(true)
    @Test fun settingsLight() = settings(false)
    @Test fun settingsDark() = settings(true)
    @Test fun receiptLight() = receipt(false)
    @Test fun receiptDark() = receipt(true)
    @Test fun loading() = compose("loading", false, ShareDraft())
    @Test fun unpaired() = compose("unpaired", true, ShareDraft(loading = false, error = R.string.share_admin))
    @Test fun partial() = compose("partial", true, ShareDraft("Studio", false,
        listOf(DraftItem(link.copy(enrich = LinkDepth.OFF))), skipped = 1))
}
