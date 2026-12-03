// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.transport.client.NotesClient
import dev.omnesis.android.transport.http.GatewayHttp
import java.io.File
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Actual persisted notes and HTTP delivery across pairing/credential changes. */
@RunWith(RobolectricTestRunner::class)
class CaptureOwnershipTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private lateinit var store: PendingNotesStore
    private val a = MockWebServer()
    private val b = MockWebServer()
    @Volatile private var owner = "gateway-a"
    @Volatile private var generation = 0
    private lateinit var files: VoiceNoteFiles

    @Before fun setUp() {
        context.deleteDatabase("omnesis_pending_notes.db")
        store = PendingNotesStore(context)
        a.start(); b.start()
        files = VoiceNoteFiles(File(context.noBackupFilesDir, "capture-owner-test"))
    }

    @After fun tearDown() { store.close(); a.shutdown(); b.shutdown() }

    private fun repo() = NotesRepository(store, gateway = {
        val capturedOwner = owner
        val capturedGeneration = generation
        val server = if (capturedOwner == "gateway-a") a else b
        NotesGateway(NotesClient(GatewayHttp(OkHttpClient(), server.url("/"), "token-$generation")),
            "device-$capturedOwner", capturedOwner,
            isCurrent = { owner == capturedOwner && generation == capturedGeneration })
    }, audioFiles = files)

    private fun response(voice: Boolean = false) = if (voice) {
        MockResponse().setResponseCode(202).setBody("""{"id":"note","transcription":"pending"}""")
    } else {
        MockResponse().setResponseCode(201).setBody("""{"id":"note","day":"2030-01-02","capturedAt":"2030-01-02T09:00:00Z","updatedAt":"2030-01-02T09:00:00Z","text":"Invented design note","surface":"android-app"}""")
    }

    private fun audio(captureOwner: String? = "gateway-a") = VoiceNoteAudio(
        files.newRecording("wav").apply { writeText("RIFF-invented-audio") }, "audio/wav", captureOwner,
    )

    @Test fun queuedNoteSurvivesRestartAndOnlyItsOriginalPairingCanDeliver() = runTest {
        a.enqueue(MockResponse().setResponseCode(503))
        assertEquals(CaptureOutcome.Queued(QueueReason.UNREACHABLE), repo().capture("Invented design note", "android-app"))
        val key = store.readAll().single().noteId
        a.takeRequest(5, TimeUnit.SECONDS)
        store.close()
        store = PendingNotesStore(context)
        owner = "gateway-b"; generation++
        val replacement = repo()
        assertEquals(DrainOutcome.SETTLED, replacement.drain())
        assertEquals(0, b.requestCount)
        assertEquals("gateway-a", store.readAll().single().ownerKey)
        assertTrue(replacement.pending.value.single().lastFailure!!.contains("original"))
        owner = "gateway-a"; generation++ // Same destination, rotated client/token.
        a.enqueue(response())
        repo().drain()
        assertTrue(a.takeRequest(5, TimeUnit.SECONDS)!!.body.readUtf8().contains(key))
        assertTrue(store.readAll().isEmpty())
    }

    @Test fun captureOwnerIsChosenBeforeBacklogDrainSuspends() = runTest {
        store.insert("backlog", "Older invented note", "2030-01-02T08:00:00Z", "android-app", ownerKey = "gateway-a")
        a.enqueue(response().setBodyDelay(400, TimeUnit.MILLISECONDS))
        val capture = async(Dispatchers.IO) { repo().capture("New invented note", "android-app") }
        withContext(Dispatchers.IO) { assertNotNull(a.takeRequest(5, TimeUnit.SECONDS)) }
        owner = "gateway-b"; generation++
        assertEquals(CaptureOutcome.Queued(QueueReason.PAIRING_CHANGED), capture.await())
        assertEquals(0, b.requestCount)
        assertEquals(1, a.requestCount)
        assertEquals(listOf("gateway-a", "gateway-a"), store.readAll().map { it.ownerKey })
    }

    @Test fun switchingDuringVoiceUploadRetainsUnacknowledgedAudioForOriginalOwner() = runTest {
        a.enqueue(response(voice = true).setBodyDelay(400, TimeUnit.MILLISECONDS))
        val capture = async(Dispatchers.IO) { repo().capture("", "android-app", audio()) }
        withContext(Dispatchers.IO) { assertNotNull(a.takeRequest(5, TimeUnit.SECONDS)) }
        owner = "gateway-b"; generation++
        assertEquals(CaptureOutcome.Queued(QueueReason.PAIRING_CHANGED), capture.await())
        val queued = store.readAll().single()
        assertEquals("gateway-a", queued.ownerKey)
        assertTrue(queued.audio!!.file.exists())
        repo().drain()
        assertEquals(0, b.requestCount)
        owner = "gateway-a"; generation++
        a.enqueue(response(voice = true))
        repo().drain()
        assertTrue(store.readAll().isEmpty())
        assertFalse(queued.audio!!.file.exists())
        assertTrue(a.takeRequest(5, TimeUnit.SECONDS)!!.body.readUtf8().contains(queued.noteId))
    }

    @Test fun incomingAudioWithAnOlderFilesystemTimestampSurvivesThePreCaptureDrain() = runTest {
        val original = audio()
        assertTrue(original.file.setLastModified(1_000))
        a.enqueue(MockResponse().setResponseCode(503))

        assertEquals(CaptureOutcome.Queued(QueueReason.UNREACHABLE), repo().capture("", "android-app", original))

        val retained = store.readAll().single()
        assertEquals("gateway-a", retained.ownerKey)
        assertEquals("RIFF-invented-audio", retained.audio!!.file.readText())
        assertEquals("/notes/voice", a.takeRequest(5, TimeUnit.SECONDS)!!.path)
    }

    @Test fun incomingAudioIsClaimedBeforeBacklogAndRemainsWithItsCallerOnCancellation() = runTest {
        val original = audio()
        assertTrue(original.file.setLastModified(1_000))
        // Simulate audio already present when the shared file owner starts.
        files = VoiceNoteFiles(original.file.parentFile!!)
        store.insert("backlog", "Older invented note", "2030-01-02T08:00:00Z", "android-app", ownerKey = "gateway-a")
        val release = CountDownLatch(1)
        a.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                check(release.await(10, TimeUnit.SECONDS)) { "backlog response was not released" }
                return response()
            }
        }
        val repository = repo()
        val capture = async(Dispatchers.IO) { repository.capture("", "android-app", original) }
        try {
            withContext(Dispatchers.IO) { assertNotNull(a.takeRequest(5, TimeUnit.SECONDS)) }
            // Another repository user shares the DI-owned audio directory, but
            // has no gateway and must not sweep this not-yet-adopted input.
            NotesRepository(store, gateway = { null }, audioFiles = files).drain()
            assertEquals("RIFF-invented-audio", original.file.readText())
            capture.cancel()
            release.countDown()
            capture.join()
            assertTrue(capture.isCancelled)
            assertEquals("RIFF-invented-audio", original.file.readText())
            assertEquals(listOf("backlog"), store.readAll().map { it.noteId })
            assertEquals(1, a.requestCount)
            assertEquals(0, b.requestCount)
        } finally {
            release.countDown()
            capture.cancel()
            capture.join()
        }
    }

    @Test fun switchingWhileTextFallbackIsAwaitingAckRetainsTheOriginalAudio() = runTest {
        a.enqueue(MockResponse().setResponseCode(409))
        a.enqueue(response().setBodyDelay(400, TimeUnit.MILLISECONDS))
        val capture = async(Dispatchers.IO) { repo().capture("An invented phone transcript", "android-app", audio()) }
        withContext(Dispatchers.IO) {
            assertEquals("/notes/voice", a.takeRequest(5, TimeUnit.SECONDS)!!.path)
            assertEquals("/notes", a.takeRequest(5, TimeUnit.SECONDS)!!.path)
        }
        owner = "gateway-b"; generation++
        assertEquals(CaptureOutcome.Queued(QueueReason.PAIRING_CHANGED), capture.await())
        val queued = store.readAll().single()
        assertEquals("gateway-a", queued.ownerKey)
        assertEquals("RIFF-invented-audio", queued.audio!!.file.readText())
        repo().drain()
        assertEquals(0, b.requestCount)
    }

    @Test fun conflictingCaptureAndAudioOwnersAreQuarantinedWithoutAnyRequest() = runTest {
        val captured = audio("gateway-a")
        val result = repo().capture("An invented transcript", "android-app", captured, ownerKey = "gateway-b")
        assertEquals(CaptureOutcome.Queued(QueueReason.PAIRING_CHANGED), result)
        val row = store.readAll().single()
        assertNull(row.ownerKey)
        assertEquals("RIFF-invented-audio", row.audio!!.file.readText())
        repo().drain()
        assertEquals(0, a.requestCount)
        assertEquals(0, b.requestCount)
    }

    @Test fun recoveryAdmissionDoesNotTriggerAnotherNotesDelivery() = runTest {
        store.insert("backlog", "An invented regular note", "2030-01-02T08:00:00Z", "android-app", ownerKey = "gateway-a")
        repo().capture("Recovered invented question", "android-watch", relayed = RelayedCapture(
            "00000000-0000-4000-8000-000000000002", Instant.parse("2030-01-02T09:00:00Z"),
            ownerKey = "gateway-a", holdForRecovery = true,
        ))
        assertEquals(0, a.requestCount)
        assertEquals(2, store.readAll().size)
        assertTrue(store.readAll().last().recoveryOnly)
    }

    @Test fun realVersionSevenAudioMigratesUnownedAndNeverUploadsAfterRestart() = runTest {
        val original = audio(captureOwner = null)
        store.close()
        context.deleteDatabase("omnesis_pending_notes.db")
        val path = context.getDatabasePath("omnesis_pending_notes.db")
        path.parentFile!!.mkdirs()
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
            db.execSQL("""CREATE TABLE pending_notes (
                _id INTEGER PRIMARY KEY AUTOINCREMENT, note_id TEXT NOT NULL,
                text TEXT NOT NULL, captured_at TEXT NOT NULL, surface TEXT NOT NULL,
                last_attempt_at TEXT, last_failure TEXT, retry_count INTEGER NOT NULL DEFAULT 0,
                audio_path TEXT, audio_mime TEXT, language TEXT, task_id TEXT,
                captured_time_zone_id TEXT, captured_utc_offset_seconds INTEGER, recording_id TEXT)""")
            db.execSQL("INSERT INTO pending_notes (note_id,text,captured_at,surface,audio_path,audio_mime) VALUES ('legacy-key','','2030-01-02T09:00:00Z','android-app',?,'audio/wav')", arrayOf(original.file.absolutePath))
            db.version = 7
        }
        store = PendingNotesStore(context)
        assertNull(store.readAll().single().ownerKey)
        store.close(); store = PendingNotesStore(context)
        val repository = repo()
        repository.drain()
        assertEquals(0, a.requestCount)
        assertEquals("legacy-key", store.readAll().single().noteId)
        assertEquals(original.file.absolutePath, store.readAll().single().audio!!.file.absolutePath)
        assertTrue(original.file.exists())
        assertEquals(NotesRepository.UNOWNED_NOTE, repository.pending.value.single().lastFailure)
    }

    @Test fun unownedVoiceAndRecoveryOnlyCopiesNeverAutomaticallyAdoptAnyPairing() = runTest {
        val repository = repo()
        repository.capture("", "android-app", audio(captureOwner = null))
        repository.capture("Recovered invented question", "android-watch", relayed = RelayedCapture(
            "00000000-0000-4000-8000-000000000001", Instant.parse("2030-01-02T09:00:00Z"),
            ownerKey = "gateway-a", holdForRecovery = true,
        ))
        store.close(); store = PendingNotesStore(context)
        repo().drain()
        owner = "gateway-b"; generation++
        val other = repo()
        other.drain()
        assertEquals(0, a.requestCount)
        assertEquals(0, b.requestCount)
        val queued = store.readAll()
        assertEquals(2, queued.size)
        assertNull(queued.first().ownerKey)
        assertTrue(queued.last().recoveryOnly)
        assertTrue(other.pending.value.all { pendingNoteNeedsAttention(it) })
        val file = queued.first().audio!!.file
        other.deletePending(queued.first().id)
        assertFalse(file.exists())
        assertEquals(1, store.readAll().size)
    }
}
