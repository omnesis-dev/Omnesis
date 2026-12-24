// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.WatchAgentRequestDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchHookResponse
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchPageDelivery
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchRoute
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What a tap does on the watch pages. All fixture data is invented. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w411dp-h891dp-xxhdpi")
class WatchPagesUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(content: @Composable () -> Unit) = compose.setContent { OmnesisTheme(darkTheme = true) { content() } }

    private val hook = WatchHook(id = "h1", format = "signed", host = "hooks.example.com", url = "https://hooks.example.com/omnesis")
    private val page = WatchPage(
        id = "w", status = "active",
        delivery = WatchPageDelivery(WatchRoute("watch_hook", host = "hooks.example.com", format = "signed")),
    )

    @Test fun `replacing the signing secret asks first`() {
        var replaced = 0
        show {
            WatchDeliveryContent(
                page, WatchManageUi(canEditHook = true, hook = WatchHookResponse(hook)),
                WatchDeliveryActions(rotateHook = { replaced++ }),
            )
        }
        compose.onNodeWithTag("watch-hook-rotate").performScrollTo().performClick()
        assertEquals(0, replaced)
        compose.onNodeWithText("Replace the signing secret?").assertIsDisplayed()
        compose.onNodeWithText("Replace secret").performClick()
        assertEquals(1, replaced)
    }

    @Test fun `closing the secret without copying it asks first`() {
        var closed = 0
        show {
            WatchDeliveryContent(
                page, WatchManageUi(canEditHook = true, hook = WatchHookResponse(hook), secret = "whsec_example"),
                WatchDeliveryActions(forgetSecret = { closed++ }),
            )
        }
        compose.onNodeWithTag("watch-secret-done").performClick()
        assertEquals(0, closed)
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithTag("watch-secret-copy").performClick()
        compose.onNodeWithTag("watch-secret-done").performClick()
        assertEquals(1, closed)
    }

    @Test fun `a long ledger shows its latest firings until asked for all`() {
        val firings = (1..9).map {
            WatchFiringDto(seq = it, firedAt = "2030-03-1${it}T09:00:00.000Z", documents = listOf(WatchFiringDocumentDto("d$it", "Invoice $it")))
        }
        show {
            WatchDetailContent(
                WatchDetailUiState(
                    loading = false, watch = WatchRecordDto(id = "w", name = "w", status = "active"), page = page, firings = firings,
                ),
                onRetry = {},
            )
        }
        assertEquals(5, compose.onAllNodesWithTag("watch-firing-row").fetchSemanticsNodes().size)
        compose.onNodeWithTag("watch-firings-all").performScrollTo().performClick()
        assertEquals(9, compose.onAllNodesWithTag("watch-firing-row").fetchSemanticsNodes().size)
    }

    @Test fun `the technical facts open in place`() {
        show {
            WatchDetailContent(
                WatchDetailUiState(
                    loading = false, watch = WatchRecordDto(id = "w", name = "invoice-due", status = "active"),
                    page = page.copy(name = "invoice-due", request = "Tell me when an invoice is due"),
                ),
                onRetry = {},
            )
        }
        compose.onNodeWithText("invoice-due", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Name").assertDoesNotExist()
        compose.onNodeWithTag("watch-technical").performScrollTo().performClick()
        compose.onNodeWithText("Name").assertExists()
        compose.onNodeWithText("invoice-due", substring = true).assertExists()
    }

    @Test fun `a request that made no watch is dismissed from its own page`() {
        var dismissed = 0
        show {
            WatchCompilingContent(
                WatchCompilingUiState(
                    request = WatchAgentRequestDto(id = "r", condition = "Tell me when the venue confirms", status = "refused"),
                    ended = true,
                ),
                onDismissRequest = { dismissed++ },
            )
        }
        compose.onNodeWithTag("watches-dismiss").performScrollTo().performClick()
        assertEquals(1, dismissed)
    }
}
