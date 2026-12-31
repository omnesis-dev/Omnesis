// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.ContentPass
import dev.omnesis.android.transport.dto.HistoryImportSpec
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncContentOffer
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
        onReconnect: (DeviceRecord) -> Unit = {},
        onStopContentPass: (ResyncContent) -> Unit = {},
        onRetryContentPass: (ResyncContent) -> Unit = {},
    ) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            SourceDetailContent(
                Loadable.Content(detail), onBack = {}, onRetry = {}, onOpenRecent = {},
                importRunning = importRunning, onSignInAgain = onSignInAgain, onChangeHost = onChangeHost, onRemove = onRemove, onStopContentPass = onStopContentPass,
                onRetryContentPass = onRetryContentPass, onReconnect = onReconnect,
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
    fun a_device_to_pair_again_comes_first_and_leads_there() {
        val laptop = DeviceRecord("travel", "travel-laptop", "collector", revokedAt = 1, needsPairing = true)
        val asked = mutableListOf<DeviceRecord>()
        val hosts = listOf(
            SourceHostDeviceUi("studio", "studio-mac", listOf(NoticeUi(NoticeSeverity.WARNING, "One folder could not be read")), MemberState.Synced),
            SourceHostDeviceUi("travel", "travel-laptop", listOf(NoticeUi(NoticeSeverity.ERROR, "Paired no more")), MemberState.NeedsReconnecting),
        )
        show(detail { copy(syncState = "needs-auth", hostDevices = hosts, reconnects = listOf(laptop)) }, onSignInAgain = {}, onReconnect = { asked += it })
        assertTrue(top("Reconnect travel-laptop") < top("One folder could not be read"))
        compose.onNodeWithText("Paired no more").assertDoesNotExist()
        compose.onNodeWithText("Needs reconnecting").assertExists()
        compose.onNodeWithText("Reconnect").performClick()
        assertEquals(listOf(laptop), asked)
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

    private fun reading(pass: ContentPass, narrow: Boolean = true, paused: Boolean = false) = detail {
        copy(contentPasses = mapOf(ResyncContent.PDFS to pass), resyncContents = mapOf(ResyncContent.PDFS to ResyncContentOffer("pdfs", narrow)), paused = paused)
    }

    @Test
    fun a_reading_of_the_pdfs_says_how_far_it_is_and_can_be_stopped() {
        val stopped = mutableListOf<ResyncContent>()
        show(reading(ContentPass("pdfs", "running", seen = 1_240, added = 12)), onStopContentPass = { stopped += it })
        compose.onNodeWithText("Only PDFs").assertExists()
        compose.onNodeWithText("1,240 checked, 12 added").assertExists()
        compose.onNodeWithContentDescription("Stop “Only PDFs” for Notes").performClick()
        assertEquals(listOf(ResyncContent.PDFS), stopped)
    }

    @Test
    fun a_reading_that_goes_on_to_its_end_offers_no_stop() {
        show(reading(ContentPass("pdfs", "running", seen = 3), narrow = false))
        compose.onNodeWithText("Reading everything again for PDFs").assertExists()
        compose.onNodeWithText("3 checked, 0 added").assertExists()
        compose.onNodeWithText("This source is read in one go and can’t be stopped.").assertExists()
        compose.onNodeWithText("Stop").assertDoesNotExist()
    }

    @Test
    fun a_reading_carried_by_one_of_everything_offers_no_stop() {
        show(reading(ContentPass("pdfs", "waiting", whole = true)))
        compose.onNodeWithText("Waiting to start").assertExists()
        compose.onNodeWithText("Stop").assertDoesNotExist()
    }

    @Test
    fun a_reading_of_a_paused_source_says_when_it_goes_on() {
        show(reading(ContentPass("pdfs", "running", seen = 3), paused = true))
        compose.onNodeWithText("The source is paused. This continues when you resume it.").assertExists()
        compose.onNodeWithText("Stop").assertExists()
    }

    @Test
    fun a_reading_that_stopped_early_keeps_what_it_brought() {
        show(reading(ContentPass("pdfs", "failed", seen = 3)))
        compose.onNodeWithText("It stopped before the end. What it brought stays.").assertExists()
        compose.onNodeWithText("Stop").assertDoesNotExist()
    }

    @Test
    fun a_refused_stop_is_explained_under_the_reading() {
        show(reading(ContentPass("pdfs", "running")).copy(result = SourceActionResult(SourceDetailAction.StopContentPass, error = "The computer is asleep")))
        assertTrue(top("The computer is asleep") > top("Only PDFs"))
        assertTrue(top("The computer is asleep") < top("Sync now"))
    }

    @Test
    fun a_reading_of_the_pdfs_that_stopped_early_says_why_without_speaking_of_pictures() {
        show(reading(ContentPass("pdfs", "failed", seen = 3, failed = 2, reason = "The service is offline.")))
        compose.onNodeWithText("It stopped before the end: The service is offline.").assertExists()
        compose.onNodeWithText("The PDFs already fetched are kept.").assertExists()
        compose.onNodeWithText("2 PDFs could not be fetched.").assertExists()
        compose.onNodeWithText("pictures already", substring = true).assertDoesNotExist()
    }

    @Test
    fun files_gone_for_good_are_told_from_those_that_could_not_be_fetched() {
        var pass by mutableStateOf(ContentPass("pdfs", "failed", failed = 3, gone = 1))
        compose.setContent {
            OmnesisTheme(darkTheme = false) { ContentPassGroup(reading(pass), enabled = true, outcome = null, onStop = {}, onRetry = {}) }
        }
        compose.onNodeWithText("2 PDFs could not be fetched.").assertExists()
        compose.onNodeWithText("1 PDF is no longer available.").assertExists()
        compose.runOnIdle { pass = pass.copy(gone = 3) }
        compose.waitForIdle()
        compose.onNodeWithText("3 PDFs are no longer available.").assertExists()
        compose.onNodeWithText("could not be fetched", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Try again").assertExists()
    }

    @Test
    fun a_reading_that_stopped_early_can_be_tried_again() {
        val retried = mutableListOf<ResyncContent>()
        show(reading(ContentPass("pdfs", "failed", seen = 3)), onRetryContentPass = { retried += it })
        compose.onNodeWithText("Try again").assertExists()
        compose.onNodeWithContentDescription("Try “Only PDFs” again for Notes").performClick()
        assertEquals(listOf(ResyncContent.PDFS), retried)
    }

    @Test
    fun a_refused_second_try_is_explained_under_the_reading() {
        show(reading(ContentPass("pdfs", "failed")).copy(result = SourceActionResult(SourceDetailAction.RetryContentPass, error = "The computer is asleep")))
        assertTrue(top("The computer is asleep") > top("Only PDFs"))
        assertTrue(top("The computer is asleep") < top("Sync now"))
    }
}
