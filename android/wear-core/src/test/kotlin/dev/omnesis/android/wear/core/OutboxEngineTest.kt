// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.wear.core

import dev.omnesis.android.wearprotocol.AskRequest
import dev.omnesis.android.wearprotocol.CaptureRoute
import dev.omnesis.android.wearprotocol.NoteAck
import dev.omnesis.android.wearprotocol.NoteCaptureTime
import dev.omnesis.android.wearprotocol.NoteOutcome
import dev.omnesis.android.wearprotocol.OutboxPolicy
import dev.omnesis.android.wearprotocol.OutboxPolicy.Trigger
import dev.omnesis.android.wearprotocol.QueuedRelay
import dev.omnesis.android.wearprotocol.RecordingMetadata
import dev.omnesis.android.wearprotocol.RecordingReceipt
import dev.omnesis.android.wearprotocol.RelayQueue
import dev.omnesis.android.wearprotocol.TextNote
import dev.omnesis.android.wearprotocol.VoiceNudge
import dev.omnesis.android.wearprotocol.VoiceRecording
import dev.omnesis.android.wearprotocol.WearCodec
import dev.omnesis.android.wearprotocol.WearDataLayer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds

@OptIn(ExperimentalCoroutinesApi::class)
class OutboxEngineTest {
    private fun outbox(body: suspend WatchHarness.() -> Unit) = runTest {
        val harness = WatchHarness(this)
        try {
            harness.body()
        } finally {
            harness.cleanUp()
        }
    }

    private fun WatchHarness.captureTime() = NoteCaptureTime.at(now, environment.zone())

    private fun WatchHarness.addRecording(ref: String, route: CaptureRoute? = CaptureRoute.NOTE) {
        core.store.recordingFile(ref).writeBytes(byteArrayOf(7, 8, 9))
        core.store.add(VoiceRecording(ref, captureTime(), "en-GB", route))
    }

    private fun WatchHarness.addNote(ref: String, text: String = "Water the ferns on Friday") {
        core.store.add(TextNote.of(text, captureTime(), ref, ownerKey = "test-owner"))
    }

    private fun WatchHarness.refs() = core.store.entries().map { it.ref }.toSet()

    private val recordingA = WearDataLayer.recordingPath("a")
    private val queuedN = WearDataLayer.queuedPath("n")

    @Test
    fun a_recording_goes_as_a_data_item_with_its_audio_and_a_nudge() = outbox {
        addRecording("a")
        val carried = core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertEquals(setOf("a"), carried)
        assertEquals("a", (link.item(recordingA) as RecordingMetadata).ref)
        assertArrayEquals(byteArrayOf(7, 8, 9), link.audio[recordingA])
        assertEquals(listOf(WearDataLayer.VOICE_NUDGE_PATH to VoiceNudge), link.sent)
        assertEquals(setOf("a"), refs())
    }

    @Test
    fun a_recording_a_data_item_already_holds_is_not_put_again() = outbox {
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        link.audio.clear()
        val carried = core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertEquals(setOf("a"), carried)
        assertTrue("the held item was not rewritten", link.audio.isEmpty())
    }

    @Test
    fun a_receipt_releases_the_recording_and_deletes_its_item() = outbox {
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        fromPhone(RecordingReceipt("a", captureOwnershipVersion = 1), WearDataLayer.RECORDING_RECEIVED_PATH)
        assertTrue(refs().isEmpty())
        assertNull(link.item(recordingA))
        assertFalse(core.store.audioFile("a").exists())
    }

    @Test
    fun an_unreachable_phone_still_gets_the_recording_item_but_no_nudge() = outbox {
        link.reachable = false
        addRecording("a")
        assertEquals(setOf("a"), core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED))
        assertTrue(link.items.containsKey(recordingA))
        assertTrue(link.sent.isEmpty())
    }

    @Test
    fun nothing_is_handed_over_while_no_phone_has_the_app() = outbox {
        link.reachable = false
        link.installed = false
        addRecording("a")
        addNote("n")
        assertTrue(core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED).isEmpty())
        assertTrue(link.items.isEmpty())
        assertEquals(setOf("a", "n"), refs())
    }

    @Test
    fun a_text_note_goes_live_to_a_reachable_phone_and_its_reply_releases_it() = outbox {
        val reply = CompletableDeferred<LinkReply>()
        link.respond = { _, _ -> reply.await() }
        addNote("n")
        assertEquals(setOf("n"), core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED))
        settle()
        assertEquals(WearDataLayer.NOTE_PATH, link.requests.single().first)
        assertEquals("n", (link.requests.single().second as TextNote).ref)
        // While the request is out the note is carried, not sent a second time.
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        settle()
        assertEquals(1, link.requests.size)
        reply.complete(link.reply(NoteAck.of(NoteOutcome.SAVED, "n")))
        settle()
        assertTrue(refs().isEmpty())
        assertTrue(link.items.isEmpty())
    }

    @Test
    fun a_refusal_without_durable_custody_keeps_the_note_for_redelivery() = outbox {
        link.respond = { _, _ -> link.reply(NoteAck.of(NoteOutcome.REJECTED, "n")) }
        addNote("n")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        settle()
        assertEquals(setOf("n"), refs())
        assertTrue(link.items.containsKey(queuedN))
    }

    @Test
    fun an_async_failure_acknowledgement_does_not_release_the_original_note() = outbox {
        link.reachable = false
        addNote("n")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        fromPhone(NoteAck.of(NoteOutcome.CAPTURE_FAILED, "n"), WearDataLayer.NOTE_ACK_PATH)
        assertEquals(setOf("n"), refs())
        assertTrue(link.items.containsKey(queuedN))
        fromPhone(NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, "n"), WearDataLayer.NOTE_ACK_PATH)
        assertTrue(refs().isEmpty())
    }

    @Test
    fun a_failed_live_note_is_queued_with_the_time_it_joined_the_outbox() = outbox {
        link.respond = { _, _ -> LinkReply.Failed(13) }
        addNote("n")
        val joined = now
        pass(5.seconds)
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        settle()
        val queued = link.item(queuedN) as QueuedRelay
        assertEquals("n", (queued.message as TextNote).ref)
        assertEquals(joined, queued.queuedAt)
        assertEquals(setOf("n"), refs())
    }

    @Test
    fun a_text_note_for_an_unreachable_phone_is_queued_at_once() = outbox {
        link.reachable = false
        addNote("n")
        assertEquals(setOf("n"), core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED))
        assertTrue(link.requests.isEmpty())
        assertTrue(link.item(queuedN) is QueuedRelay)
        // The queued item carries it, so reconnecting does not send it again.
        link.reachable = true
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        settle()
        assertTrue(link.requests.isEmpty())
    }

    @Test
    fun an_acknowledgement_for_a_queued_note_releases_it_and_deletes_its_item() = outbox {
        link.reachable = false
        addNote("n")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        fromPhone(NoteAck.of(NoteOutcome.SAVED, "n"), WearDataLayer.NOTE_PATH)
        assertTrue(refs().isEmpty())
        assertNull(link.item(queuedN))
    }

    @Test
    fun a_failed_put_is_counted_and_retried_after_its_backoff() = outbox {
        link.putsSucceed = false
        addRecording("a")
        assertTrue(core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED).isEmpty())
        val entry = core.store.entries().single()
        assertEquals(1, entry.failures)
        assertEquals(now + OutboxPolicy.backoff(1).inWholeMilliseconds, retries.last())

        link.putsSucceed = true
        // A retry before the backoff ends waits.
        pass(10.seconds)
        assertTrue(core.outbox.flush(Trigger.RETRY).isEmpty())
        pass(OutboxPolicy.backoff(1))
        assertEquals(setOf("a"), core.outbox.flush(Trigger.RETRY))
        // Carried now: the only pass left is the one that would drop it after a week.
        assertEquals(entry.queuedAt + OutboxPolicy.RETENTION.inWholeMilliseconds + 1, retries.last())
    }

    @Test
    fun with_no_phone_app_anywhere_nothing_is_handed_over_and_a_pass_stays_scheduled() = outbox {
        link.reachable = false
        link.installed = false
        addRecording("a")
        addNote("n")

        assertTrue(core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED).isEmpty())

        assertTrue(link.items.isEmpty())
        assertTrue(link.requests.isEmpty())
        assertEquals(setOf("a", "n"), refs())
        assertTrue("waiting for a phone app is not a failed delivery", core.store.entries().all { it.failures == 0 })
        assertEquals(now + OutboxPolicy.UNCARRIED_RECHECK.inWholeMilliseconds, retries.last())
    }

    @Test
    fun each_scheduled_pass_with_still_no_phone_app_schedules_the_next() = outbox {
        link.reachable = false
        link.installed = false
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)

        repeat(3) {
            pass(OutboxPolicy.UNCARRIED_RECHECK)
            core.retryOutbox()
            assertTrue(link.items.isEmpty())
            assertEquals(now + OutboxPolicy.UNCARRIED_RECHECK.inWholeMilliseconds, retries.last())
        }
    }

    @Test
    fun a_scheduled_pass_hands_over_to_a_phone_app_whose_arrival_was_never_announced() = outbox {
        link.reachable = false
        link.installed = false
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)

        // The phone app appears, and nothing tells the watch.
        link.reachable = true
        link.installed = true
        pass(OutboxPolicy.UNCARRIED_RECHECK)
        core.retryOutbox()

        assertTrue(link.items.containsKey(recordingA))
        assertEquals(listOf(WearDataLayer.VOICE_NUDGE_PATH), link.sent.map { it.first })
    }

    @Test
    fun expired_audio_is_retained_without_scheduling_a_retry_in_the_past() = outbox {
        link.reachable = false
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        val expiry = retries.last()
        assertEquals(now + OutboxPolicy.RETENTION.inWholeMilliseconds + 1, expiry)

        pass(OutboxPolicy.RETENTION + 1.seconds)
        core.retryOutbox()

        assertEquals(setOf("a"), refs())
        assertEquals(0, core.store.droppedCount)
        assertTrue(checkNotNull(retries.last()) > now)
    }

    @Test
    fun the_last_confirmation_cancels_the_scheduled_pass() = outbox {
        link.reachable = false
        addRecording("a")
        addNote("n")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)

        fromPhone(RecordingReceipt("a", captureOwnershipVersion = 1), WearDataLayer.RECORDING_RECEIVED_PATH)
        assertTrue("one note still waits", retries.last() != null)
        fromPhone(NoteAck.of(NoteOutcome.SAVED, "n"), WearDataLayer.NOTE_PATH)

        assertTrue(refs().isEmpty())
        assertNull(retries.last())
    }

    @Test
    fun the_link_changing_sends_a_failed_entry_without_waiting_out_its_backoff() = outbox {
        link.putsSucceed = false
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        link.putsSucceed = true
        assertEquals(setOf("a"), core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED))
    }

    @Test
    fun old_text_notes_expire_while_original_audio_remains_recoverable() = outbox {
        link.reachable = false
        addRecording("a")
        addNote("n")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        pass(OutboxPolicy.RETENTION + 1.minutes)
        assertEquals(setOf("a"), core.outbox.flush(Trigger.RETRY))
        assertEquals(setOf("a"), refs())
        assertTrue(link.items.containsKey(recordingA))
        assertFalse(link.items.containsKey(queuedN))
        assertEquals(1, core.store.droppedCount)
        assertEquals(VoiceNoteState.Dropped(1), core.voiceNote.state.value)
    }

    @Test
    fun an_item_for_a_note_no_longer_waiting_is_deleted() = outbox {
        link.items[recordingA] = WearCodec.encode(VoiceRecording("a", captureTime(), "en-GB").toMetadata())
        link.items[queuedN] = WearCodec.encode(QueuedRelay(TextNote.of("Call the plumber", captureTime(), "n"), now))
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertTrue(link.items.isEmpty())
    }

    @Test
    fun a_queued_question_too_old_to_answer_is_left_for_the_phone_to_report() = outbox {
        val path = WearDataLayer.queuedPath("q")
        link.items[path] = WearCodec.encode(QueuedRelay(AskRequest("When does the pool open?", "q"), now))
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertTrue(link.items.containsKey(path))
        // Expired: the phone, not the watch, is the one that says so.
        pass(RelayQueue.ASK_EXPIRY + 1.seconds)
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertTrue(link.items.containsKey(path))
        // The original question remains for local recovery even after a week.
        pass(OutboxPolicy.RETENTION)
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertTrue(link.items.containsKey(path))
    }

    @Test
    fun the_newest_fifty_entries_are_kept_and_the_rest_dropped() = outbox {
        link.reachable = false
        repeat(OutboxPolicy.MAX_ENTRIES + 2) { index ->
            addNote("n$index")
            pass(1.seconds)
        }
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertEquals(OutboxPolicy.MAX_ENTRIES, refs().size)
        assertFalse("n0" in refs())
        assertFalse("n1" in refs())
        assertEquals(2, core.store.droppedCount)
    }

    @Test
    fun launch_and_a_link_change_each_run_the_outbox() = outbox {
        addRecording("a")
        core.launched()
        settle()
        assertTrue(link.items.containsKey(recordingA))
        addRecording("b")
        core.linkChanged()
        settle()
        assertTrue(link.items.containsKey(WearDataLayer.recordingPath("b")))
    }

    @Test
    fun a_scheduled_retry_runs_a_retry_pass() = outbox {
        link.putsSucceed = false
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        link.putsSucceed = true
        pass(OutboxPolicy.backoff(1) + 1.seconds)
        core.retryOutbox()
        assertTrue(link.items.containsKey(recordingA))
    }

    @Test
    fun retention_is_measured_from_when_the_note_joined_the_outbox() = outbox {
        link.reachable = false
        addNote("old")
        pass(6.days)
        addNote("new")
        pass(2.days)
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertEquals(setOf("new"), refs())
    }
    @Test
    fun an_artifact_only_released_question_is_adopted_durably_before_its_old_item_is_removed() = outbox {
        link.reachable = false
        val legacy = WearDataLayer.LEGACY_QUEUED_PATH_PREFIX + "legacy-question"
        link.items[legacy] = WearCodec.encode(QueuedRelay(AskRequest("Original old question", "legacy-question"), now))
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertFalse(link.items.containsKey(legacy))
        val restarted = OutboxStore(java.io.File(storage, "outbox"), environment::now)
        val original = restarted.entries().single().content as AskRequest
        assertEquals("Original old question", original.question)
        assertNull(original.ownerKey)
        assertTrue(original.recoveryOnly)
        val safe = link.item(WearDataLayer.queuedPath(original.ref)) as QueuedRelay
        assertEquals(original, safe.message)
    }

    @Test
    fun failed_durable_adoption_keeps_the_sole_legacy_question_artifact() = outbox {
        val blocked = java.io.File(storage, "outbox")
        blocked.writeText("not a directory")
        val legacy = WearDataLayer.LEGACY_QUEUED_PATH_PREFIX + "legacy-question"
        val original = QueuedRelay(AskRequest("Original old question", "legacy-question"), now)
        link.items[legacy] = WearCodec.encode(original)
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertEquals(original, link.item(legacy))
        assertFalse(link.items.containsKey(WearDataLayer.queuedPath("legacy-question")))
    }

    @Test
    fun legacy_items_do_not_count_as_safe_carried_copies_of_new_outbox_entries() = outbox {
        link.reachable = false
        addNote("n", "Original owned note")
        val legacy = WearDataLayer.LEGACY_QUEUED_PATH_PREFIX + "n"
        link.items[legacy] = WearCodec.encode(QueuedRelay(TextNote.of("Stale old copy", captureTime(), "n"), now))
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertFalse(link.items.containsKey(legacy))
        val safe = link.item(WearDataLayer.queuedPath("n")) as QueuedRelay
        assertEquals("Original owned note", (safe.message as TextNote).text)
        assertEquals("test-owner", (safe.message as TextNote).ownerKey)
    }

    @Test
    fun a_legacy_asset_without_a_local_original_is_retained_for_new_phone_recovery() = outbox {
        val legacy = WearDataLayer.LEGACY_RECORDING_PATH_PREFIX + "asset-only"
        link.items[legacy] = WearCodec.encode(VoiceRecording("asset-only", captureTime(), "en-GB").toMetadata())
        link.audio[legacy] = byteArrayOf(4, 5, 6)
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertTrue(link.items.containsKey(legacy))
        assertArrayEquals(byteArrayOf(4, 5, 6), link.audio[legacy])
    }

    @Test
    fun a_live_question_is_staged_before_the_first_request_and_restart_never_replays_it() = outbox {
        link.respond = { _, _ -> kotlinx.coroutines.awaitCancellation() }
        core.enterQuestion()
        settle()
        core.textEntered(TextInputPurpose.QUESTION, "Original interrupted question")
        settle()
        assertEquals(1, link.requests.size)
        val original = core.store.entries().single().content as AskRequest
        assertTrue(original.recoveryOnly)
        assertTrue(link.items.isEmpty())
        val restarted = WatchHarness(test, storage)
        restarted.core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertTrue("restart only hands over manual recovery, never another live ask", restarted.link.requests.isEmpty())
        val queued = restarted.link.item(WearDataLayer.queuedPath(original.ref)) as QueuedRelay
        assertEquals(original, queued.message)
    }

    @Test
    fun unsupported_live_ask_with_failed_local_storage_keeps_visible_original_text_without_speaking_it() = outbox {
        java.io.File(storage, "outbox").writeText("not a directory")
        link.respond = { _, _ -> LinkReply.Failed() }
        core.enterQuestion()
        settle()
        core.textEntered(TextInputPurpose.QUESTION, "Original unsaved question")
        settle()
        val shown = core.ask.state.value as AskState.Answered
        assertTrue(shown.text.contains("Original unsaved question"))
        assertTrue(shown.text.contains("Could not keep"))
        assertTrue(speech.spoken.none { it.first.contains("Original unsaved question") })
        assertTrue("a failed staging write must precede every live request", link.requests.isEmpty())
        assertTrue(core.store.entries().isEmpty())
    }

    @Test
    fun a_cached_capable_gate_never_sends_captures_to_an_older_recipient_and_retains_live_ask() = outbox {
        link.gate = dev.omnesis.android.wearprotocol.DictationGate(false, 0, now,
            captureOwnershipSupported = true, ownerKey = "gateway-a")
        var wrongGatewayCalls = 0
        // The actual released service accepts only these exact request paths.
        link.respond = { path, message ->
            if (path == "/omnesis/ask" || path == "/omnesis/note") {
                wrongGatewayCalls++
                when (message) {
                    is TextNote -> link.reply(NoteAck("saved", message.ref))
                    is AskRequest -> link.reply(dev.omnesis.android.wearprotocol.AskResult.of(dev.omnesis.android.wearprotocol.AskOutcome.Answered("Control answer"), message.ref))
                    else -> LinkReply.Failed()
                }
            } else LinkReply.Failed()
        }
        // Positive control: this source-derived old dispatcher really would forward a legacy note.
        link.request("/omnesis/note", WearCodec.encode(TextNote.of("Control", captureTime(), "control")))
        link.request("/omnesis/ask", WearCodec.encode(AskRequest("Control", "control-ask")))
        assertEquals(2, wrongGatewayCalls)
        wrongGatewayCalls = 0
        link.requests.clear()
        core.store.recordingFile("a").writeBytes(byteArrayOf(7, 8, 9))
        core.store.add(VoiceRecording("a", captureTime(), "en-GB", ownerKey = "gateway-a"))
        core.store.add(TextNote.of("Original note", captureTime(), "n", ownerKey = "gateway-a"))
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        core.enterQuestion()
        settle()
        core.textEntered(TextInputPurpose.QUESTION, "Original question")
        settle()
        assertEquals(0, wrongGatewayCalls)
        assertTrue(link.requests.all { it.first.startsWith("/omnesis/capture-v1/") })
        assertTrue(link.items.keys.all { it.startsWith("/omnesis/capture-v1/") })
        val retained = core.store.entries().first { it.content is AskRequest }.content as AskRequest
        assertEquals("gateway-a", retained.ownerKey)
        assertEquals("Original question", retained.question)
        assertTrue(retained.recoveryOnly)
        assertArrayEquals(byteArrayOf(7, 8, 9), core.store.audioFile("a").readBytes())
        assertEquals(3, core.store.entries().size)
        // An upgraded phone accepts the v1 payloads into durable custody.
        // Production service/SQLite tests separately exercise this boundary.
        val phoneAudio = java.io.File(storage, "new-phone-original.m4a")
        phoneAudio.writeBytes(link.audio.getValue(WearDataLayer.recordingPath("a")))
        fromPhone(RecordingReceipt("a", captureOwnershipVersion = 1), WearDataLayer.RECORDING_RECEIVED_PATH)
        val recovered = mutableListOf<AskRequest>()
        for ((path, payload) in link.items.toMap()) {
            val queued = WearCodec.decode(payload) as? QueuedRelay ?: continue
            val question = queued.message as? AskRequest
            if (question != null) {
                assertTrue(question.recoveryOnly)
                recovered += question
            }
            val ref = WearDataLayer.queuedRef(path) ?: continue
            fromPhone(NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, ref), WearDataLayer.NOTE_ACK_PATH)
        }
        assertEquals(listOf("Original question"), recovered.map { it.question })
        assertArrayEquals(byteArrayOf(7, 8, 9), phoneAudio.readBytes())
        assertTrue(core.store.entries().isEmpty())
        assertEquals(0, wrongGatewayCalls)
    }

    @Test
    fun expired_legacy_text_survives_its_first_flush_to_an_already_upgraded_phone() = outbox {
        core.store.add(TextNote.of("Original legacy note", captureTime(), "legacy"))
        pass(8.days)
        link.reachable = false
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        assertEquals(setOf("legacy"), refs())
        assertEquals(0, core.store.droppedCount)
        val queued = link.item(WearDataLayer.queuedPath("legacy")) as QueuedRelay
        assertNull((queued.message as TextNote).ownerKey)
        assertEquals("Original legacy note", (queued.message as TextNote).text)
        fromPhone(NoteAck("saved", "legacy"), WearDataLayer.NOTE_ACK_PATH)
        assertEquals(setOf("legacy"), refs())
        fromPhone(NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, "legacy"), WearDataLayer.NOTE_ACK_PATH)
        assertTrue(refs().isEmpty())
    }

    @Test
    fun a_delayed_old_note_ack_after_a_new_gate_does_not_prove_durable_custody() = outbox {
        link.gate = checkNotNull(core.gates.current()).copy(captureOwnershipSupported = false)
        addNote("n")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        fromPhone(NoteAck("saved", "n"), WearDataLayer.NOTE_ACK_PATH)
        assertEquals(setOf("n"), refs())
        link.gate = link.gate!!.copy(captureOwnershipSupported = true)
        link.reachable = false
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        fromPhone(NoteAck("saved", "n"), WearDataLayer.NOTE_ACK_PATH)
        assertEquals(setOf("n"), refs())
        fromPhone(NoteAck("saved", "n", captureOwnershipVersion = 999), WearDataLayer.NOTE_ACK_PATH)
        assertEquals(setOf("n"), refs())
        fromPhone(NoteAck.of(NoteOutcome.QUEUED_ON_PHONE, "n"), WearDataLayer.NOTE_ACK_PATH)
        assertTrue(refs().isEmpty())
    }

    @Test
    fun an_old_phone_keeps_audio_on_watch_across_restart_age_limit_and_old_ack() = outbox {
        link.gate = checkNotNull(core.gates.current()).copy(captureOwnershipSupported = false)
        addRecording("a")
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        core.outbox.confirmed("a")
        assertEquals(setOf("a"), refs())
        assertTrue(link.items.isEmpty())
        pass(8.days)
        core.outbox.flush(Trigger.RETRY)
        assertEquals(setOf("a"), refs())
        val reloaded = OutboxStore(java.io.File(storage, "outbox"), environment::now)
        assertArrayEquals(byteArrayOf(7, 8, 9), reloaded.audioFile("a").readBytes())
        link.gate = link.gate!!.copy(captureOwnershipSupported = true)
        core.outbox.flush(Trigger.LINK_MAY_HAVE_CHANGED)
        // Expired captures stay locally recoverable; they are never silently pruned.
        assertEquals(setOf("a"), refs())
        // An old phone's ACK can arrive after the new capability gate.
        fromPhone(RecordingReceipt("a"), WearDataLayer.RECORDING_RECEIVED_PATH)
        assertEquals(setOf("a"), refs())
        fromPhone(RecordingReceipt("a", captureOwnershipVersion = 1), WearDataLayer.RECORDING_RECEIVED_PATH)
        assertTrue(refs().isEmpty())
    }

}
