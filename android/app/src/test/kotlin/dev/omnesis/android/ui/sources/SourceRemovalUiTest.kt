// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.components.STOP_CONTRIBUTING_LABEL
import dev.omnesis.android.designsystem.components.StopContributingRow
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceChange
import dev.omnesis.android.sources.SourceChanges
import dev.omnesis.android.transport.MembershipOutbox
import dev.omnesis.android.transport.SourceMembership
import dev.omnesis.android.transport.dto.SourceRecord
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class SourceRemovalUiTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun cancel_leaves_no_durable_detach_but_confirm_queues_it_offline() = runTest {
        val store = mutableMapOf<String, String>()
        val outbox = MembershipOutbox(
            read = { store[it] },
            write = { key, value -> if (value == null) store.remove(key) else store[key] = value },
        )
        val membership = SourceMembership(admin = { null }, deviceId = { "dev-phone" }, outbox = outbox, scope = this)
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                StopContributingRow(onConfirm = { membership.stopContributing("notes:local") })
            }
        }
        compose.onNodeWithText(STOP_CONTRIBUTING_LABEL).performClick()
        compose.onNodeWithText("Cancel").performClick()
        assertTrue(outbox.pending().isEmpty())
        compose.onNodeWithText(STOP_CONTRIBUTING_LABEL).performClick()
        compose.onNodeWithText("Stop").performClick()
        assertTrue(outbox.pending().single().sourceId == "notes:local")
    }

    @Test
    fun removed_source_has_no_stale_mutating_actions() {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SourceDetailContent(
                    dev.omnesis.android.ui.common.Loadable.Error(SourceNoLongerAvailable()), {}, {}, {},
                )
            }
        }
        compose.onNodeWithText("This source no longer exists").assertExists()
        compose.onNodeWithText("Sync now").assertDoesNotExist()
        compose.onNodeWithText("Remove whole source").assertDoesNotExist()
    }

    @Test
    fun a_source_removed_here_is_confirmed_by_name() {
        var left = false
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SourceDetailContent(
                    dev.omnesis.android.ui.common.Loadable.Error(SourceNoLongerAvailable(removedLabel = "Notes")), { left = true }, {}, {},
                )
            }
        }
        compose.onNodeWithText("Notes was removed").assertExists()
        compose.onNodeWithText("This source no longer exists").assertDoesNotExist()
        compose.onNodeWithText("Remove whole source").assertDoesNotExist()
        compose.onNodeWithText("Back to sources").performClick()
        assertTrue(left)
    }

    @Test
    fun a_removed_source_leaves_the_list_for_its_removals() {
        val notes = SourceRecord(id = "notes:local", type = "notes", accountId = "local")
        val mail = SourceRecord(id = "mail:maya@example.com", type = "mail", accountId = "maya@example.com")
        val (sources, removals) = withRemoved(notes.id, listOf(notes, mail), emptyList())
        assertEquals(listOf(mail), sources)
        assertEquals(listOf(notes.id), removals.map { it.id })
        assertEquals("hearing of it twice changes nothing", sources to removals, withRemoved(notes.id, sources, removals))
    }

    @Test
    fun another_screen_hears_what_happened_to_a_source() = runTest(UnconfinedTestDispatcher()) {
        val changes = SourceChanges()
        val heard = mutableListOf<SourceChange>()
        backgroundScope.launch { changes.events.toList(heard) }
        changes.announce(SourceChange.Updated("mail:local"))
        changes.announce(SourceChange.Removed("notes:local"))
        assertEquals(listOf(SourceChange.Updated("mail:local"), SourceChange.Removed("notes:local")), heard)
    }

    @Test
    fun whole_source_removal_requires_confirmation_and_cancel_does_nothing() {
        var removed = false
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                RemoveSourceSheetBody(onConfirm = { removed = true }, onCancel = {})
            }
        }
        compose.onNodeWithText("Remove whole source?").assertExists()
        compose.onNodeWithText("Your backups and files you exported are not deleted.", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Details").performClick()
        compose.onNodeWithText("Your backups and files you exported are not deleted.", substring = true).assertExists()
        compose.onNodeWithText("Cancel").performClick()
        assertTrue(!removed)
        compose.onNodeWithText("Remove whole source").performClick()
        assertTrue(removed)
    }
}
