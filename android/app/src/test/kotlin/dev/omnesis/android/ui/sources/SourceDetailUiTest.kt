// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.HistoryImportSpec
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.ui.common.Loadable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A source's page: what is wrong comes first, and each action answers where it was asked. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h1600dp-xxhdpi")
class SourceDetailUiTest {
    @get:Rule val compose = createComposeRule()

    private val studio = DeviceChoice("studio", "studio-mac")
    private val travel = DeviceChoice("travel", "travel-laptop")

    private fun detail(change: SourceDetailUi.() -> SourceDetailUi = { this }) = SourceDetailUi(
        sourceId = "notes:local", label = "Notes", accountId = "local", icon = SourceIconModel(fallbackInitial = "N"), type = "notes",
        hostDevices = listOf(SourceHostDeviceUi("studio", "studio-mac")),
        syncState = "synced", lastSyncAt = null, percentIndexed = null, progressPercent = null, progressMessage = null,
        admin = SourceAdminUi(members = listOf(studio)),
    ).change()

    private fun show(
        detail: SourceDetailUi,
        importRunning: Boolean = false,
        onSignInAgain: (() -> Unit)? = null,
        onChangeHost: (HostChange, String) -> Unit = { _, _ -> },
        onRemove: () -> Unit = {},
    ) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            SourceDetailContent(
                Loadable.Content(detail), onBack = {}, onRetry = {}, onOpenRecent = {},
                importRunning = importRunning, onSignInAgain = onSignInAgain, onChangeHost = onChangeHost, onRemove = onRemove,
            )
        }
    }

    private fun top(text: String) = compose.onNodeWithText(text, substring = true).getUnclippedBoundsInRoot().top

    @Test
    fun a_failed_action_says_why_between_its_own_row_and_the_next_group() {
        show(detail { copy(result = SourceActionResult(SourceDetailAction.Sync, error = "The computer is asleep")) })
        assertTrue(top("The computer is asleep") > top("Sync now"))
        assertTrue(top("The computer is asleep") < top("Pause syncing"))
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion)).assertExists()
    }

    @Test
    fun the_sign_in_to_renew_is_with_the_problem_and_nowhere_else() {
        var asked = 0
        val notice = NoticeUi(NoticeSeverity.ERROR, "Access was revoked")
        show(
            detail { copy(syncState = "needs-auth", hostDevices = listOf(SourceHostDeviceUi("studio", "studio-mac", listOf(notice)))) },
            onSignInAgain = { asked += 1 },
        )
        assertTrue(top("Access was revoked") < top("Sync now"))
        compose.onNodeWithText("Sign in again").performClick()
        assertEquals(1, asked)
    }

    @Test
    fun while_one_action_runs_the_others_wait() {
        show(detail { copy(running = SourceDetailAction.Pause) })
        compose.onNodeWithText("Sync now").assertIsNotEnabled()
        compose.onNodeWithText("Remove whole source").assertIsNotEnabled()
        compose.onNodeWithText("Recent items").assertIsEnabled()
    }

    @Test
    fun a_running_import_is_named_on_its_row() {
        val spec = HistoryImportSpec(label = "Import", fields = emptyList())
        show(detail { copy(admin = admin.copy(historyImport = spec)) }, importRunning = true)
        compose.onNodeWithText("Importing…", useUnmergedTree = true).assertExists()
    }

    @Test
    fun removing_comes_last_and_asks_first() {
        var removed = false
        show(detail(), onRemove = { removed = true })
        assertTrue(top("Remove whole source") > top("About this source"))
        compose.onNodeWithText("Remove whole source").performScrollTo().performClick()
        compose.onNodeWithText("Remove whole source?").assertExists()
        assertTrue(!removed)
    }

    @Test
    fun a_device_is_picked_before_it_is_removed_and_the_page_says_what_goes() {
        val admin = SourceAdminUi(sharesHosts = true, members = listOf(studio, travel), detachDeletes = true, memberModes = ResyncMode.entries)
        val confirmed = mutableListOf<String>()
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                HostChangeSheetBody(HostChange.Detach, "Notes", admin, onConfirm = { confirmed += it.id }, onCancel = {})
            }
        }
        compose.onNodeWithText("Remove device and its data").assertIsNotEnabled()
        compose.onNodeWithText("travel-laptop").performClick()
        compose.onNodeWithText("Everything travel-laptop sent for Notes is deleted from Omnesis.", substring = true).assertExists()
        compose.onNodeWithText("Remove device and its data").performClick()
        assertEquals(listOf("travel"), confirmed)
    }
}
