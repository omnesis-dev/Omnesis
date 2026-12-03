// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.transport.client.NotesClient
import dev.omnesis.android.transport.http.GatewayHttp
import java.io.File
import java.nio.file.Files
import java.time.Instant
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Voice notes through the quick-capture pipeline: `POST /notes/voice` with the audio,
 * the plain-text fallback when the gateway will not transcribe, the offline queue
 * carrying the audio, and the audio file deleted on every path that finishes with it.
 * The audio is invented bytes; the transcripts are invented text.
 */
@RunWith(RobolectricTestRunner::class)
class VoiceNoteDeliveryTest {

    private lateinit var server: MockWebServer
    private lateinit var store: PendingNotesStore
    private lateinit var folder: File
    private lateinit var files: VoiceNoteFiles

    @Before fun setUp() {
        server = MockWebServer().also { it.start() }
        store = PendingNotesStore(ApplicationProvider.getApplicationContext())
        folder = Files.createTempDirectory("voice-notes").toFile()
        files = VoiceNoteFiles(folder)
    }

    @After fun tearDown() {
        runCatching { server.shutdown() }
        folder.deleteRecursively()
    }

    private fun repo(paired: Boolean = true) = NotesRepository(
        store = store,
        gateway = {
            if (paired) {
                NotesGateway(NotesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok")), "dev-1", ownerKey = "test-owner")
            } else {
                null
            }
        },
        audioFiles = files,
        language = { "fr-FR" },
        now = { NOW },
    )

    /** Audio timestamps share the repository clock instead of the host filesystem clock. */
    private fun recording(): VoiceNoteAudio =
        VoiceNoteAudio(files.newRecording("wav").apply {
            writeText(AUDIO)
            assertTrue(setLastModified(NOW.toEpochMilli() + 1))
        }, "audio/wav", ownerKey = "test-owner")

    private fun accepted() = MockResponse().setResponseCode(202).setBody("""{"id":"n1","transcription":"pending"}""")

    private fun entry() = MockResponse().setResponseCode(201).setBody(
        """{"id":"n1","day":"2026-07-13","capturedAt":"2026-07-13T09:00:00.000Z",
            "updatedAt":"2026-07-13T09:00:00.000Z","text":"x"}""",
    )

    private fun refusal(status: Int, code: String) =
        MockResponse().setResponseCode(status).setBody("""{"error":"refused","code":"$code"}""")

    @Test
    fun a_voice_note_is_posted_with_its_audio_and_the_audio_is_deleted() = runTest {
        server.enqueue(accepted())
        val outcome = repo().capture("  Pick up basil  ", "android-tile", recording())

        assertEquals(CaptureOutcome.Posted, outcome)
        val request = server.takeRequest()
        assertEquals("/notes/voice", request.path)
        assertTrue(request.getHeader("Content-Type")!!.startsWith("multipart/form-data"))
        val body = request.body.readUtf8()
        assertTrue(body.contains("name=\"note\""))
        assertTrue(body.contains("\"text\":\"Pick up basil\""))
        assertTrue(body.contains("\"surface\":\"android-tile\""))
        assertTrue(body.contains("\"language\":\"fr-FR\""))
        assertTrue(body.contains("name=\"audio\""))
        assertTrue(body.contains("Content-Type: audio/wav"))
        assertTrue(body.contains(AUDIO))
        assertTrue(store.readAll().isEmpty())
        assertTrue(folder.listFiles().orEmpty().isEmpty())
    }

    /**
     * The capture drains the backlog, and so sweeps the folder, before it adopts its
     * recording. A recording this process made must survive that sweep even when its
     * timestamp reads earlier than the repository: filesystem clocks are coarser than the
     * wall clock, and the wall clock can step back.
     */
    @Test
    fun a_recording_stamped_before_the_repository_survives_the_captures_own_sweep() = runTest {
        val repo = repo()
        val audio = recording().apply { assertTrue(file.setLastModified(NOW.toEpochMilli() - 1)) }
        server.enqueue(accepted())

        assertEquals(CaptureOutcome.Posted, repo.capture("", "android-app", audio))

        val request = server.takeRequest()
        assertEquals("/notes/voice", request.path)
        assertTrue(request.body.readUtf8().contains(AUDIO))
    }

    @Test
    fun a_gateway_that_will_not_transcribe_gets_the_phones_transcript_as_a_plain_note() = runTest {
        server.enqueue(refusal(409, "DICTATION_DISABLED"))
        server.enqueue(entry())

        val outcome = repo().capture("Call the florist", "android-app", recording())

        assertEquals(CaptureOutcome.Posted, outcome)
        assertEquals("/notes/voice", server.takeRequest().path)
        val text = server.takeRequest()
        assertEquals("/notes", text.path)
        assertTrue(text.body.readUtf8().contains("\"text\":\"Call the florist\""))
        assertTrue(folder.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun a_temporarily_refused_voice_note_without_transcript_keeps_its_only_audio_and_retries() = runTest {
        server.enqueue(refusal(503, "TRANSCRIBER_UNAVAILABLE"))
        assertEquals(CaptureOutcome.Queued(QueueReason.UNREACHABLE), repo().capture("", "android-app", recording()))
        val queued = store.readAll().single()
        assertEquals("test-owner", queued.ownerKey)
        assertEquals(AUDIO, queued.audio!!.file.readText())
        server.enqueue(refusal(503, "TRANSCRIBER_UNAVAILABLE"))
        assertEquals(DrainOutcome.RETRY_LATER, repo().drain())
        assertTrue(queued.audio!!.file.exists())
        server.enqueue(accepted())
        assertEquals(DrainOutcome.SETTLED, repo().drain())
        assertTrue(store.readAll().isEmpty())
        assertFalse(queued.audio!!.file.exists())
    }

    @Test
    fun missing_or_disabled_transcription_holds_audio_until_original_gateway_accepts_it() = runTest {
        for (status in listOf(404, 409)) {
            server.enqueue(refusal(status, "DICTATION_UNAVAILABLE"))
            assertEquals(CaptureOutcome.Queued(QueueReason.FEATURE_OFF), repo().capture("", "android-app", recording()))
            val queued = store.readAll().single()
            assertEquals(AUDIO, queued.audio!!.file.readText())
            assertFalse(queued.recoveryOnly)
            server.enqueue(accepted())
            assertEquals(DrainOutcome.SETTLED, repo().drain())
            assertTrue(store.readAll().isEmpty())
            assertFalse(queued.audio!!.file.exists())
        }
    }

    @Test
    fun oversized_sole_audio_is_explicit_recovery_only_even_on_its_original_gateway() = runTest {
        server.enqueue(refusal(413, "PAYLOAD_TOO_LARGE"))
        assertEquals(CaptureOutcome.Queued(QueueReason.RECOVERY_ONLY), repo().capture("", "android-app", recording()))
        val queued = store.readAll().single()
        assertTrue(queued.recoveryOnly)
        assertEquals(AUDIO, queued.audio!!.file.readText())
        repo().drain()
        assertEquals(1, server.requestCount)
        assertTrue(queued.audio!!.file.exists())
    }

    @Test
    fun queued_oversized_sole_audio_becomes_recovery_only_without_losing_bytes() = runTest {
        repo(paired = false).capture("", "android-app", recording())
        val audio = store.readAll().single().audio!!.file
        server.enqueue(refusal(413, "PAYLOAD_TOO_LARGE"))
        repo().drain()
        assertTrue(store.readAll().single().recoveryOnly)
        assertEquals(AUDIO, audio.readText())
        repo().drain()
        assertEquals(1, server.requestCount)
    }

    @Test
    fun failed_text_fallback_keeps_original_audio_until_a_delivery_is_acknowledged() = runTest {
        server.enqueue(refusal(409, "DICTATION_DISABLED"))
        server.enqueue(refusal(503, "UNAVAILABLE"))
        assertEquals(CaptureOutcome.Queued(QueueReason.UNREACHABLE), repo().capture("A phone transcript", "android-app", recording()))
        val queued = store.readAll().single()
        assertEquals(AUDIO, queued.audio!!.file.readText())
        server.enqueue(refusal(409, "DICTATION_DISABLED"))
        server.enqueue(entry())
        repo().drain()
        assertTrue(store.readAll().isEmpty())
        assertFalse(queued.audio!!.file.exists())
    }

    @Test
    fun an_unreachable_gateway_queues_the_note_with_its_audio() = runTest {
        server.enqueue(MockResponse().setResponseCode(502).setBody("bad gateway"))

        val outcome = repo().capture("", "android-assistant", recording())

        assertEquals(CaptureOutcome.Queued(QueueReason.UNREACHABLE), outcome)
        val queued = store.readAll().single()
        assertEquals("", queued.text)
        assertEquals("fr-FR", queued.language)
        val audio = queued.audio!!
        // The file belongs to the note now, under its id.
        assertTrue(audio.file.name.startsWith("note-${queued.noteId}-"))
        assertEquals("wav", audio.file.extension)
        assertEquals(AUDIO, audio.file.readText())
    }

    @Test
    fun a_note_queued_while_unpaired_is_delivered_with_its_audio_by_the_drain() = runTest {
        repo(paired = false).capture("Water the ferns", "android-tile", recording())
        val queued = store.readAll().single()
        assertTrue(queued.audio!!.file.exists())

        server.enqueue(accepted())
        repo().drain()

        val request = server.takeRequest()
        assertEquals("/notes/voice", request.path)
        assertTrue(request.body.readUtf8().contains("\"id\":\"${queued.noteId}\""))
        assertTrue(store.readAll().isEmpty())
        assertFalse(queued.audio!!.file.exists())
    }

    @Test
    fun the_drain_keeps_a_voice_note_without_transcript_the_gateway_cannot_take_yet() = runTest {
        repo(paired = false).capture("", "android-tile", recording())
        store.insert("typed", "Typed afterwards", "2026-07-13T10:00:00.000Z", "android-app", ownerKey = "test-owner")
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Not found"}"""))
        server.enqueue(entry())

        repo().drain()

        assertEquals("/notes/voice", server.takeRequest().path)
        assertEquals("/notes", server.takeRequest().path)
        val kept = store.readAll().single()
        assertEquals("", kept.text)
        assertEquals(1, kept.retryCount)
        assertTrue(kept.audio!!.file.exists())
    }

    @Test
    fun the_drain_sends_a_refused_voice_note_with_a_transcript_as_text() = runTest {
        repo(paired = false).capture("Renew the passport", "android-app", recording())
        val audio = store.readAll().single().audio!!.file
        server.enqueue(refusal(503, "TRANSCRIBER_UNAVAILABLE"))
        server.enqueue(entry())

        repo().drain()

        assertEquals("/notes/voice", server.takeRequest().path)
        assertEquals("/notes", server.takeRequest().path)
        assertTrue(store.readAll().isEmpty())
        assertFalse(audio.exists())
    }

    @Test
    fun discarding_a_queued_voice_note_deletes_its_audio() = runTest {
        val repo = repo(paired = false)
        repo.capture("", "android-app", recording())
        val queued = store.readAll().single()

        repo.deletePending(queued.id)

        assertTrue(store.readAll().isEmpty())
        assertFalse(queued.audio!!.file.exists())
    }

    @Test
    fun held_capture_preserves_audio_without_draining_unrelated_files() = runTest {
        val repo = repo(paired = false)
        val audio = recording().apply { assertTrue(file.setLastModified(NOW.toEpochMilli())) }
        val orphan = files.newRecording("wav").apply {
            writeText(AUDIO)
            assertTrue(setLastModified(NOW.toEpochMilli() - 1))
        }

        assertEquals(CaptureOutcome.Queued(QueueReason.PAIRING_CHANGED), repo.capture("", "android-app", audio))

        assertEquals(AUDIO, store.readAll().single().audio!!.file.readText())
        assertTrue(orphan.exists())
        repo.drain()
        assertFalse(orphan.exists())
    }

    @Test
    fun a_drain_deletes_only_earlier_audio_no_queued_note_needs() = runTest {
        val repo = repo(paired = false)
        repo.capture("", "android-app", recording())
        val kept = store.readAll().single().audio!!.file.apply { setLastModified(1_000) }
        val orphan = files.newRecording("wav").apply { writeText(AUDIO); setLastModified(1_000) }
        val inProgress = recording().file

        repo.drain()

        assertTrue(kept.exists())
        assertFalse(orphan.exists())
        assertTrue(inProgress.exists())
    }

    @Test
    fun a_typed_note_is_unchanged_by_voice_notes() = runTest {
        server.enqueue(entry())
        repo().capture("Just typed", "android-app")
        assertEquals("/notes", server.takeRequest().path)
        assertNull(store.readAll().firstOrNull())
    }

    private companion object {
        const val AUDIO = "RIFF-invented-audio-bytes"
        val NOW = Instant.parse("2026-07-13T09:00:00.000Z")
    }
}
