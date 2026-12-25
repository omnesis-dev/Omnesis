// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.share.DraftItem
import dev.omnesis.android.share.ShareComposer
import dev.omnesis.android.share.ShareDraft
import dev.omnesis.android.transport.dto.ShareItem
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ShareImageScreenshotTest {
    @get:Rule val compose = createComposeRule()
    @get:Rule val temp = TemporaryFolder()

    private val url = "https://example.org/exhibit"

    private fun ticket(): DraftItem {
        val image = Bitmap.createBitmap(720, 320, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(image)
        canvas.drawColor(Color.rgb(24, 54, 64))
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(145, 235, 208); textSize = 25f }
        canvas.drawText("STUDIO   /   ADMIT ONE", 36f, 64f, paint)
        paint.color = Color.WHITE
        paint.textSize = 56f
        canvas.drawText("Natural light", 36f, 169f, paint)
        paint.textSize = 32f
        canvas.drawText("Sunday   ·   10 am", 36f, 250f, paint)
        val qr = QRCodeWriter().encode(url, BarcodeFormat.QR_CODE, 248, 248)
        val pixels = IntArray(248 * 248) { if (qr[it % 248, it / 248]) Color.BLACK else Color.WHITE }
        image.setPixels(pixels, 0, 248, 436, 36, 248, 248)
        val file = temp.newFile()
        file.outputStream().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        return DraftItem(ShareItem.Attachment("Workshop ticket.png", "image/png"), file, file.length())
    }

    private fun capture(dark: Boolean) {
        var draft by mutableStateOf(ShareDraft("Studio", false, listOf(ticket()), note = "Bring a reflector."))
        compose.setContent {
            OmnesisTheme(darkTheme = dark) { ShareComposer(draft, {}, { draft = it }, {}) }
        }
        compose.waitUntil(5000) { compose.onAllNodesWithText("Read QR code").fetchSemanticsNodes().isNotEmpty() }
        val mode = if (dark) "dark" else "light"
        compose.onRoot().captureRoboImage("src/test/roborazzi/share_image_$mode.png")
        compose.onNodeWithText("Rotate 90°").performClick()
        assertEquals(1, draft.items.single().quarterTurns)
        compose.onNodeWithText("Read QR code").performClick()
        compose.waitUntil(5000) { draft.items.size == 2 }
        assertEquals(ShareItem.Quote(url), draft.items.last().payload)
    }

    @Test fun imageLight() = capture(false)
    @Test fun imageDark() = capture(true)
}
