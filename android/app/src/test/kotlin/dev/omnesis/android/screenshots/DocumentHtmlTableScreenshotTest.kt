// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.document.DocumentDetailContent
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DocumentHtmlTableScreenshotTest {
    @Test fun extracted_table_light() = capture(false)
    @Test fun extracted_table_dark() = capture(true)

    private fun capture(dark: Boolean) {
        val document = DocumentDetail(
            id = "table-example", providerId = "sample:local", sourceId = "sample:local", externalId = "table-example",
            title = "Stationery inventory", contentHash = "fictional-table",
            content = """
                # Supplies

                Current stock, grouped by item and colour.

                <table><thead><tr><th colspan="2">Item</th><th>Units</th></tr></thead><tbody><tr><td>Pencils</td><td>Blue &amp; green</td><td>12</td></tr><tr><td>Paper</td><td></td><td>9</td></tr></tbody></table>

                Plain text cells also keep **literal markers**.

                <table><tr><td>Reference</td><td>**A12**</td></tr><tr><td>Website label</td><td><a href="https://example.org">Catalogue</a></td></tr></table>
            """.trimIndent(),
            sourceCreatedAt = "2026-01-01T12:00:00Z", sourceUpdatedAt = "2026-01-01T12:00:00Z", ingestedAt = "2026-01-01T12:00:00Z",
        )
        captureRoboImage(filePath = "src/test/roborazzi/document_html_table_${if (dark) "dark" else "light"}.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    DocumentDetailContent(state = Loadable.Content(document), onBack = {}, onRetry = {}, readOnly = true)
                }
            }
        }
    }
}
