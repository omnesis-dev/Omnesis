// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.ResyncOffer
import dev.omnesis.android.transport.dto.LabFlags
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncContentNote
import dev.omnesis.android.transport.dto.ResyncContentOffer
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.ui.common.Loadable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The words of the Resync sheet, which the portal and iOS print too. */
class ResyncCopyTest {
    @Test
    fun copy_names_the_source_and_matches_the_portal() {
        assertEquals("Resync Gmail", ResyncCopy.title("Gmail"))
        val inPlace = ResyncCopy.option(ResyncMode.IN_PLACE, "Gmail", brainNote = true)
        assertEquals("In place", inPlace.title)
        assertEquals(
            "Reads Gmail again and updates what is already here. Your records keep their place, " +
                "anything you deleted stays deleted, and search keeps working meanwhile.",
            inPlace.body,
        )
        assertNull(inPlace.note)
        val fromScratch = ResyncCopy.option(ResyncMode.FROM_SCRATCH, "Gmail", brainNote = false)
        assertEquals("From scratch", fromScratch.title)
        assertEquals(
            "Deletes everything indexed from Gmail, then imports it again. Search for this source " +
                "is empty until it finishes, and items you had deleted one by one come back.",
            fromScratch.body,
        )
        assertNull(fromScratch.note)
        assertEquals("Resync", ResyncCopy.confirm(ResyncMode.IN_PLACE))
        assertEquals("Delete and resync", ResyncCopy.confirm(ResyncMode.FROM_SCRATCH))
    }

    @Test
    fun brain_line_sits_under_from_scratch_only_when_asked() {
        assertEquals(
            "What the Brain built from Gmail will point at records that no longer exist.",
            ResyncCopy.option(ResyncMode.FROM_SCRATCH, "Gmail", brainNote = true).note,
        )
        assertNull(ResyncCopy.option(ResyncMode.FROM_SCRATCH, "Gmail", brainNote = false).note)
    }

    @Test
    fun footnote_needs_both_modes() {
        assertEquals(
            "In place never deletes, so it does not clear duplicate or stray records. From scratch is the tool for that.",
            ResyncCopy.footnote(ResyncMode.entries),
        )
        assertNull(ResyncCopy.footnote(listOf(ResyncMode.IN_PLACE)))
        assertNull(ResyncCopy.footnote(listOf(ResyncMode.FROM_SCRATCH)))
    }

    @Test
    fun brain_note_needs_an_experimental_gateway_with_the_brain_on() {
        assertTrue(resyncBrainNote(experimental = true, lab = LabFlags(brain = true)))
        assertFalse(resyncBrainNote(experimental = true, lab = LabFlags(brain = false, tasks = true)))
        assertFalse(resyncBrainNote(experimental = false, lab = LabFlags(brain = true)))
        assertFalse(resyncBrainNote(experimental = false, lab = LabFlags()))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ResyncSheetUiTest {
    @get:Rule val compose = createComposeRule()

    private val brainLine = "What the Brain built from Gmail will point at records that no longer exist."

    private fun detail(offer: ResyncOffer, brainNote: Boolean = false) = SourceDetailUi(
        sourceId = "gmail:maya.reeves@example.org", label = "Gmail", accountId = "maya.reeves@example.org",
        icon = SourceIconModel(fallbackInitial = "G"), type = "gmail",
        hostDevices = listOf(SourceHostDeviceUi("dev-host-0001", "studio-desktop")),
        syncState = "synced", lastSyncAt = null, percentIndexed = null,
        progressPercent = null, progressMessage = null,
        resync = offer, resyncBrainNote = brainNote,
    )

    private fun showDetail(offer: ResyncOffer, brainNote: Boolean = false, onResync: (ResyncMode) -> Unit = {}) =
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SourceDetailContent(
                    Loadable.Content(detail(offer, brainNote)),
                    onBack = {}, onRetry = {}, onOpenRecent = {}, onResync = { onResync(it.mode) },
                )
            }
        }

    private fun showSheet(brainNote: Boolean = false, onConfirm: (ResyncMode) -> Unit = {}, onCancel: () -> Unit = {}) =
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                ResyncSheetBody("Gmail", ResyncOffer.Choice(ResyncMode.entries), brainNote, { onConfirm(it.mode) }, onCancel)
            }
        }

    @Test
    fun sheet_opens_on_in_place_and_confirming_deletes_nothing() {
        val confirmed = mutableListOf<ResyncMode>()
        showSheet(onConfirm = { confirmed += it })
        compose.onNodeWithText("Resync Gmail").assertExists()
        compose.onNode(hasText("In place")).assertIsSelected()
        compose.onNode(hasText("From scratch")).assertIsNotSelected()
        compose.onNodeWithText(ResyncCopy.FOOTNOTE).assertExists()
        compose.onNodeWithText("Delete and resync").assertDoesNotExist()
        compose.onNodeWithText("Resync").performClick()
        assertEquals(listOf(ResyncMode.IN_PLACE), confirmed)
    }

    @Test
    fun choosing_from_scratch_turns_the_confirmation_into_a_delete() {
        val confirmed = mutableListOf<ResyncMode>()
        showSheet(onConfirm = { confirmed += it })
        compose.onNode(hasText("From scratch")).performClick()
        compose.onNode(hasText("From scratch")).assertIsSelected()
        compose.onNodeWithText("Resync").assertDoesNotExist()
        compose.onNodeWithText("Delete and resync").performClick()
        assertEquals(listOf(ResyncMode.FROM_SCRATCH), confirmed)
    }

    @Test
    fun cancel_confirms_nothing() {
        val confirmed = mutableListOf<ResyncMode>()
        var cancelled = false
        showSheet(onConfirm = { confirmed += it }, onCancel = { cancelled = true })
        compose.onNode(hasText("From scratch")).performClick()
        compose.onNodeWithText("Cancel").performClick()
        assertTrue(cancelled)
        assertTrue(confirmed.isEmpty())
    }

    @Test
    fun brain_line_shows_under_from_scratch_when_the_gateway_runs_the_brain() {
        showSheet(brainNote = true)
        compose.onNodeWithText(brainLine, substring = true).assertDoesNotExist()
        compose.onNode(hasText("From scratch")).performClick()
        compose.onNodeWithText(brainLine, substring = true).assertExists()
    }

    @Test
    fun brain_line_is_absent_otherwise() {
        showSheet(brainNote = false)
        compose.onNode(hasText("From scratch")).performClick()
        compose.onNodeWithText(brainLine, substring = true).assertDoesNotExist()
    }

    @Test
    fun detail_opens_the_sheet_and_resyncs_in_the_chosen_mode() {
        val resynced = mutableListOf<ResyncMode>()
        showDetail(ResyncOffer.Choice(ResyncMode.entries), onResync = { resynced += it })
        compose.onNodeWithText("Resync").performClick()
        compose.onNodeWithText("Resync Gmail").assertExists()
        compose.onNodeWithText("Resync this source?").assertDoesNotExist()
        // Inside the sheet's own window the controls are driven through their click
        // actions: under Robolectric the sheet is not laid out where a touch would land.
        compose.onNode(hasText("From scratch")).performSemanticsAction(SemanticsActions.OnClick)
        compose.onNodeWithText("Delete and resync").performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf(ResyncMode.FROM_SCRATCH), resynced)
    }

    @Test
    fun older_gateway_keeps_the_plain_confirmation_and_offers_no_in_place() {
        val resynced = mutableListOf<ResyncMode>()
        showDetail(ResyncOffer.WipeOnly, onResync = { resynced += it })
        compose.onNodeWithText("Resync").performClick()
        compose.onNodeWithText("Resync this source?").assertExists()
        compose.onNodeWithText(
            "All ingested documents for this source will be deleted and re-fetched from scratch. Large sources can take a while.",
        ).assertExists()
        compose.onNode(hasText("In place")).assertDoesNotExist()
        compose.onNode(hasText("Resync") and hasAnyAncestor(isDialog())).performClick()
        assertEquals(listOf(ResyncMode.FROM_SCRATCH), resynced)
    }

    @Test
    fun source_that_cannot_be_resynced_has_no_resync_action() {
        showDetail(ResyncOffer.Unavailable)
        compose.onNodeWithText("Sync now").assertExists()
        compose.onNodeWithText("Resync").assertDoesNotExist()
    }

    private val pdfsAlone = ResyncContentOffer("pdfs", narrow = true)

    private fun showContents(
        contents: Map<ResyncContent, ResyncContentOffer> = mapOf(ResyncContent.PICTURES to ResyncContentOffer("pictures"), ResyncContent.PDFS to pdfsAlone),
        onConfirm: (ResyncRequest) -> Unit = {},
    ) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            ResyncSheetBody(
                "Gmail", ResyncOffer.Choice(ResyncMode.entries), brainNote = false, onConfirm = onConfirm, onCancel = {},
                contents = contents,
            )
        }
    }

    @Test
    fun what_can_be_missed_stands_under_the_content_it_is_about() {
        showContents(
            mapOf(
                ResyncContent.PICTURES to ResyncContentOffer("pictures", narrow = true, note = ResyncContentNote.MAY_MISS_INLINE),
                ResyncContent.PDFS to pdfsAlone.copy(note = ResyncContentNote.MAY_MISS_EXPIRED),
            ),
        )
        compose.onNode(hasText("Only pictures") and hasText("Pictures placed inside the text of a message can be missed.")).assertExists()
        compose.onNode(hasText("Only PDFs") and hasText("Files the service no longer keeps cannot be fetched.")).assertExists()
        compose.onNodeWithText("whole source is read again", substring = true).assertDoesNotExist()
    }

    @Test
    fun a_folder_kept_in_the_cloud_says_what_is_not_on_the_computer() {
        showContents(
            mapOf(ResyncContent.PICTURES to ResyncContentOffer("pictures", narrow = true, note = ResyncContentNote.MAY_MISS_CLOUD_ONLY)),
        )
        compose.onNode(
            hasText("Only pictures") and hasText("Files that are only in the cloud, not on the computer, can’t be fetched."),
        ).assertExists()
    }

    @Test
    fun one_kind_of_content_leaves_no_question_of_how() {
        val confirmed = mutableListOf<ResyncRequest>()
        showContents { confirmed += it }
        compose.onNode(hasText("Everything")).assertIsSelected()
        compose.onNode(hasText("From scratch")).performScrollTo().performClick()
        compose.onNodeWithText("Only pictures").performScrollTo().performClick()
        compose.onNodeWithText("How").assertDoesNotExist()
        compose.onNode(hasText("From scratch")).assertDoesNotExist()
        compose.onNodeWithText("Delete and resync").assertDoesNotExist()
        compose.onNodeWithText("whole source is read again", substring = true).assertExists()
        compose.onNodeWithText("Reads pictures in Gmail again", substring = true).assertExists()
        compose.onNodeWithText(
            "This can take long and cannot be stopped, only paused in Sources. Nothing is deleted.", substring = true,
        ).assertExists()
        compose.onNodeWithText("Resync").performClick()
        assertEquals(listOf(ResyncRequest(ResyncMode.IN_PLACE, content = ResyncContent.PICTURES)), confirmed)
    }

    @Test
    fun going_back_to_everything_asks_how_again_and_starts_from_what_deletes_nothing() {
        val confirmed = mutableListOf<ResyncRequest>()
        showContents { confirmed += it }
        compose.onNode(hasText("From scratch")).performScrollTo().performClick()
        compose.onNodeWithText("Only PDFs").performScrollTo().performClick()
        compose.onNode(hasText("Everything")).performScrollTo().performClick()
        compose.onNode(hasText("In place")).assertIsSelected()
        compose.onNodeWithText("Resync").performClick()
        assertEquals(listOf(ResyncRequest(ResyncMode.IN_PLACE)), confirmed)
    }

    @Test
    fun without_contents_the_sheet_does_not_ask_what_to_read() {
        showSheet()
        compose.onNodeWithText("What to read again").assertDoesNotExist()
        compose.onNodeWithText("Everything").assertDoesNotExist()
        compose.onNodeWithText("How").assertExists()
    }

    private fun showMembers(modes: List<ResyncMode>, onConfirm: (ResyncMode, String?) -> Unit) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            ResyncSheetBody(
                "Gmail", ResyncOffer.Choice(ResyncMode.entries), brainNote = false, onConfirm = { onConfirm(it.mode, it.deviceId) }, onCancel = {},
                members = ResyncMembers(listOf(DeviceChoice("studio", "studio-mac"), DeviceChoice("travel", "travel-laptop")), modes),
            )
        }
    }

    @Test
    fun a_shared_source_starts_on_the_whole_source() {
        val confirmed = mutableListOf<Pair<ResyncMode, String?>>()
        showMembers(ResyncMode.entries) { mode, device -> confirmed += mode to device }
        compose.onNodeWithText("Resync").performClick()
        assertEquals(listOf<Pair<ResyncMode, String?>>(ResyncMode.IN_PLACE to null), confirmed)
    }

    @Test
    fun one_device_is_resynced_from_scratch_only_where_its_data_is_its_own() {
        val confirmed = mutableListOf<Pair<ResyncMode, String?>>()
        showMembers(ResyncMode.entries) { mode, device -> confirmed += mode to device }
        compose.onNodeWithText("travel-laptop").performScrollTo().performClick()
        compose.onNode(hasText("From scratch")).performScrollTo().performClick()
        compose.onNodeWithText("Deletes everything travel-laptop sent for Gmail", substring = true).assertExists()
        compose.onNodeWithText("Delete and resync").performClick()
        assertEquals(listOf<Pair<ResyncMode, String?>>(ResyncMode.FROM_SCRATCH to "travel"), confirmed)
    }

    @Test
    fun picking_a_device_that_shares_its_records_leaves_only_in_place() {
        val confirmed = mutableListOf<Pair<ResyncMode, String?>>()
        showMembers(listOf(ResyncMode.IN_PLACE)) { mode, device -> confirmed += mode to device }
        // A choice made for the whole source does not carry a delete over to one device.
        compose.onNode(hasText("From scratch")).performScrollTo().performClick()
        compose.onNodeWithText("studio-mac").performScrollTo().performClick()
        compose.onNode(hasText("From scratch")).assertDoesNotExist()
        compose.onNodeWithText("Delete and resync").assertDoesNotExist()
        compose.onNodeWithText("Resync").performClick()
        assertEquals(listOf<Pair<ResyncMode, String?>>(ResyncMode.IN_PLACE to "studio"), confirmed)
    }
}
