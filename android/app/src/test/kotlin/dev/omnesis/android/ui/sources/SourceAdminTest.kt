// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.transport.dto.SourceActionAnswer
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceResyncOutcome
import dev.omnesis.android.transport.dto.SourceSyncCounts
import dev.omnesis.android.transport.dto.SourceSyncMember
import dev.omnesis.android.transport.dto.SourceSyncOutcome
import dev.omnesis.android.transport.dto.SourceSyncStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SourceAdminTest {
    private val res get() = RuntimeEnvironment.getApplication().resources
    private val names = mapOf("studio" to "studio-mac", "travel" to "travel-laptop")

    private fun source(json: String) = OmnesisJson.decodeFromString<SourceRecord>(json)
    private fun device(id: String, extra: String = "") =
        OmnesisJson.decodeFromString<DeviceRecord>("""{"id":"$id","name":"${names[id] ?: id}","kind":"collector"$extra}""")
    private fun descriptor(extra: String) =
        OmnesisJson.decodeFromString<SerializedDescriptor>("""{"id":"notes","name":"Notes"$extra}""")

    private fun shared(mode: String) = source(
        """{"id":"notes:local","type":"notes","accountId":"local","deviceId":"studio","multiDeviceMode":"$mode",
        "resyncModes":["in-place","from-scratch"],"joinCandidates":["third"],
        "members":["studio","travel"]}""",
    )

    @Test
    fun a_partitioned_source_warns_that_leaving_deletes_and_can_wipe_one_device() {
        val ui = sourceAdminUi(shared("partitioned"), null, listOf(device("studio"), device("travel"), device("third")), null)
        assertTrue(ui.sharesHosts && ui.detachDeletes)
        assertEquals(listOf("studio-mac", "travel-laptop"), ui.members.map { it.name })
        assertEquals(listOf("third"), ui.join.map { it.id })
        assertEquals(ResyncMode.entries, ui.memberModes)
        assertTrue(ui.move.isEmpty())
        val said = consequence(res, HostChange.Detach, "Notes", ui, ui.members[1])
        assertEquals("Everything travel-laptop sent for Notes is deleted from Omnesis. What the other devices sent stays.", said.text)
        assertTrue(said.details.orEmpty().contains("The last device cannot be removed."))
    }

    @Test
    fun devices_that_share_records_leave_them_behind_and_only_re_read_in_place() {
        val ui = sourceAdminUi(shared("replicated"), null, listOf(device("studio"), device("travel")), null)
        assertFalse(ui.detachDeletes)
        assertEquals(listOf(ResyncMode.IN_PLACE), ui.memberModes)
        assertEquals(
            "studio-mac stops reading Notes. What is already in Omnesis stays.",
            consequence(res, HostChange.Detach, "Notes", ui, ui.members[0]).text,
        )
        // Hosts that take turns share one position, so one of them cannot be re-read alone.
        assertTrue(sourceAdminUi(shared("handoff"), null, emptyList(), null).memberModes.isEmpty())
    }

    @Test
    fun a_single_host_source_moves_and_never_joins() {
        val record = source(
            """{"id":"notes:local","type":"notes","accountId":"local","deviceId":"studio","multiDeviceMode":"exclusive"}""",
        )
        val ui = sourceAdminUi(
            record,
            descriptor(""","devices":[{"id":"studio","name":"studio-mac"},{"id":"travel","name":"travel-laptop"}]"""),
            listOf(device("studio"), device("travel"), device("third")),
            null,
        )
        assertEquals(listOf("travel"), ui.move.map { it.id })
        assertFalse(ui.sharesHosts)
        assertEquals(
            "travel-laptop reads Notes from now on, and studio-mac stops. What is already in Omnesis stays. " +
                "If the source needs a sign-in, sign in again on travel-laptop afterwards.",
            consequence(res, HostChange.Move, "Notes", ui, ui.move.single()).text,
        )
    }

    @Test
    fun a_source_devices_push_to_is_synced_only_by_the_phone_that_sends_it() {
        val record = source(
            """{"id":"steps:local","type":"steps","accountId":"local","deviceId":"phone","pushBased":true}""",
        )
        assertFalse(sourceAdminUi(record, null, emptyList(), "other").canSync)
        assertFalse(sourceAdminUi(record, null, emptyList(), null).canSync)
        assertTrue(sourceAdminUi(record, null, emptyList(), "phone").canSync)
    }

    @Test
    fun a_gateway_that_predates_the_fields_offers_nothing_new() {
        val ui = sourceAdminUi(
            source("""{"id":"notes:local","type":"notes","accountId":"local","deviceId":"studio"}"""),
            descriptor(""), listOf(device("studio"), device("travel")), null,
        )
        assertEquals(SourceAdminUi(members = listOf(DeviceChoice("studio", "studio-mac"))), ui)
    }

    @Test
    fun an_import_and_page_capture_come_from_the_descriptor() {
        val record = shared("exclusive")
        val spec = ""","setupGuide":"browser-extension","historyImport":{"label":"Import","fields":[{"key":"path","type":"directory"}]}"""
        val ui = sourceAdminUi(record, descriptor(spec), emptyList(), null)
        assertNotNull(ui.historyImport)
        assertTrue(ui.capturesPages)
        val archived = sourceAdminUi(record.copy(archived = true), descriptor(spec), emptyList(), null)
        assertNull(archived.historyImport)
        assertFalse(archived.capturesPages)
    }

    @Test
    fun each_device_says_what_it_is_doing() {
        val record = shared("handoff").copy(leaseHolder = "studio")
        val status = OmnesisJson.decodeFromString<SourceSyncStatus>(
            """{"sourceId":"notes:local","state":"needs-auth","members":[
            {"sourceId":"notes:local","deviceId":"studio","state":"needs-auth"}]}""",
        )
        assertEquals(MemberState.NeedsSignIn, memberState(record, status, device("studio"), "studio"))
        assertEquals(MemberState.Standby, memberState(record, status, device("travel"), "travel"))
        assertEquals(MemberState.Offline, memberState(record, status, device("travel", ""","online":false"""), "travel"))
        val lost = device("studio", ""","revokedAt":1,"needsPairing":true""")
        assertEquals(MemberState.NeedsReconnecting, memberState(record, status, lost, "studio"))
        assertEquals(MemberState.Idle, memberState(shared("replicated"), status, null, "travel"))
    }

    private fun said(answer: SourceActionAnswer) = SourceActionNote(SourceActionNote.Kind.Answered(answer), names).text(res)

    @Test
    fun a_sync_says_which_devices_took_it() {
        assertEquals("Sync sent", said(SourceActionAnswer.Sync(SourceSyncOutcome())))
        assertEquals(
            "Sync skipped; studio-mac was already syncing",
            said(SourceActionAnswer.Sync(SourceSyncOutcome("studio", SourceSyncCounts(triggered = 0)))),
        )
        assertEquals(
            "Sync skipped; the source is paused on studio-mac",
            said(SourceActionAnswer.Sync(SourceSyncOutcome("studio", SourceSyncCounts(triggered = 0, disabled = 1)))),
        )
        val partly = SourceActionAnswer.Sync(
            SourceSyncOutcome(
                results = listOf(
                    SourceSyncMember("studio", ok = true, triggered = 1),
                    SourceSyncMember("travel", ok = false, error = "offline"),
                ),
            ),
        )
        assertEquals("Sync sent to studio-mac; failed on travel-laptop (offline)", said(partly))
        assertTrue(SourceActionNote(SourceActionNote.Kind.Answered(partly), names).failed)
        assertFalse(SourceActionNote(SourceActionNote.Kind.Answered(SourceActionAnswer.Sync(SourceSyncOutcome())), names).failed)
    }

    @Test
    fun a_resync_says_where_it_went_and_whether_it_deleted() {
        assertEquals("Resync queued; no device is online", said(SourceActionAnswer.Resync(SourceResyncOutcome())))
        assertEquals(
            "Resync sent to studio-mac; travel-laptop was already syncing; nothing was deleted",
            said(SourceActionAnswer.Resync(SourceResyncOutcome("in-place", deviceIds = listOf("studio"), skipped = listOf("travel")))),
        )
        assertEquals(
            "Resync sent to travel-laptop; its contribution was removed first",
            said(SourceActionAnswer.Resync(SourceResyncOutcome("from-scratch", "stream", deviceIds = listOf("travel")))),
        )
    }

    @Test
    fun a_resync_of_one_kind_of_content_says_when_the_whole_source_is_read() {
        fun outcome(narrow: Boolean) =
            SourceActionAnswer.Resync(SourceResyncOutcome("in-place", deviceIds = listOf("studio"), content = "pictures", narrow = narrow))
        assertEquals("Resync sent to studio-mac; nothing was deleted; the whole source is read again", said(outcome(narrow = false)))
        assertEquals("Resync sent to studio-mac; nothing was deleted", said(outcome(narrow = true)))
    }

    @Test
    fun a_resync_of_one_kind_of_content_follows_the_sync_in_progress() {
        val waiting = SourceResyncOutcome("in-place", skipped = listOf("studio"), content = "pictures", narrow = true)
        assertEquals(
            "Resync queued; it starts on studio-mac once the sync in progress ends; nothing was deleted",
            said(SourceActionAnswer.Resync(waiting)),
        )
        assertEquals(
            "Resync sent to travel-laptop; it starts on studio-mac once the sync in progress ends; nothing was deleted",
            said(SourceActionAnswer.Resync(waiting.copy(deviceIds = listOf("travel")))),
        )
        assertEquals(
            "Resync skipped; studio-mac was already syncing; nothing was deleted; the whole source is read again",
            said(SourceActionAnswer.Resync(waiting.copy(narrow = false))),
        )
    }

    @Test
    fun a_move_names_the_device_that_took_over() {
        assertEquals(
            "travel-laptop reads Notes from now on.",
            SourceActionNote(SourceActionNote.Kind.Moved("Notes", "travel"), names).text(res),
        )
    }
}
