// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import androidx.test.core.app.ApplicationProvider
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SqliteRecordingOutboxTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    private val outbox = SqliteRecordingOutbox(context, "test-recordings-${System.nanoTime()}.db")

    @After fun tearDown() = outbox.close()

    private fun session(id: String) = OutboxSession(
        id = id, title = "Site walkthrough", startedAt = "2026-03-02T09:00:00Z",
        startedTimeZoneId = "Europe/Rome", startedUtcOffsetSeconds = 3600, language = "en-GB",
        chunkCount = null, endedAt = null, created = false, finished = false, refusal = null, ownerKey = "persisted-owner",
    )

    private fun chunk(id: String, seq: Int, file: File?) = OutboxChunk(
        sessionId = id, seq = seq, startedAt = "2026-03-02T09:0$seq:00Z", durationMs = 60_000,
        silent = file == null, interrupted = seq == 1, file = file, mimeType = file?.let { "audio/mp4" },
    )

    private fun audioFile() = File.createTempFile("chunk", ".m4a", context.cacheDir).apply { writeBytes(byteArrayOf(9)) }

    @Test fun keepsSessionsAndChunksAcrossReopening() = runTest {
        outbox.addSession(session("a"))
        outbox.addSession(session("a")) // a repeat is ignored
        val file = audioFile()
        outbox.addChunk(chunk("a", 0, file))
        outbox.addChunk(chunk("a", 1, null))
        outbox.markStopped("a", 2, "2026-03-02T09:02:00Z")
        outbox.setCreated("a", true)

        val stored = outbox.sessions().single()
        val expected = session("a").copy(
            chunkCount = 2,
            endedAt = "2026-03-02T09:02:00Z",
            created = true,
            chunksFiled = 2,
            filedUntil = "2026-03-02T09:02:00Z",
        )
        assertEquals(expected, stored)
        outbox.setCreated("a", false)
        assertFalse(outbox.sessions().single().created)
        val chunks = outbox.pendingChunks("a")
        assertEquals(listOf(0, 1), chunks.map { it.seq })
        assertEquals(file.absolutePath, chunks[0].file?.absolutePath)
        assertTrue(chunks[1].silent)
        assertTrue(chunks[1].interrupted)
        assertNull(chunks[1].file)
    }

    @Test fun captureOwnerSurvivesClosingAndReopeningTheDatabase() = runTest {
        val name = "test-recording-owner-${System.nanoTime()}.db"
        val first = SqliteRecordingOutbox(context, name)
        val audio = audioFile()
        first.addSession(session("a"))
        first.addChunk(chunk("a", 0, audio))
        first.close()
        val reopened = SqliteRecordingOutbox(context, name)
        try {
            assertEquals("persisted-owner", reopened.sessions().single().ownerKey)
            // Retrying under a different pairing cannot rewrite the immutable owner.
            reopened.addSession(session("a").copy(ownerKey = "other-owner"))
            assertEquals("persisted-owner", reopened.sessions().single().ownerKey)
            assertEquals(audio.absolutePath, reopened.pendingChunks("a").single().file!!.absolutePath)
        } finally {
            reopened.close()
            context.deleteDatabase(name)
        }
    }

    @Test fun versionTwoAudioRemainsUnownedAfterMigration() = runTest {
        val name = "test-recording-legacy-${System.nanoTime()}.db"
        val path = context.getDatabasePath(name)
        val audio = audioFile()
        path.parentFile!!.mkdirs()
        android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
            db.execSQL("""CREATE TABLE sessions (
                id TEXT PRIMARY KEY, title TEXT, started_at TEXT NOT NULL,
                started_time_zone_id TEXT, started_utc_offset_seconds INTEGER, language TEXT,
                chunk_count INTEGER, ended_at TEXT, created INTEGER NOT NULL DEFAULT 0,
                finished INTEGER NOT NULL DEFAULT 0, refusal TEXT,
                chunks_filed INTEGER NOT NULL DEFAULT 0, filed_until TEXT,
                ambient INTEGER NOT NULL DEFAULT 0)""")
            db.execSQL("""CREATE TABLE chunks (
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                seq INTEGER NOT NULL, started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL,
                silent INTEGER NOT NULL, interrupted INTEGER NOT NULL, path TEXT, mime_type TEXT,
                PRIMARY KEY (session_id, seq))""")
            db.execSQL("INSERT INTO sessions (id, started_at) VALUES ('legacy', '2026-03-02T09:00:00Z')")
            db.execSQL("INSERT INTO chunks (session_id, seq, started_at, duration_ms, silent, interrupted, path, mime_type) VALUES ('legacy', 0, '2026-03-02T09:00:00Z', 60000, 0, 0, ?, 'audio/mp4')", arrayOf(audio.absolutePath))
            db.version = 2
        }
        val migrated = SqliteRecordingOutbox(context, name)
        try {
            val legacy = migrated.sessions().single()
            assertNull(legacy.ownerKey)
            assertTrue(legacy.heldForOwner("current-owner")!!.contains("delete this local copy"))
            assertEquals("legacy", legacy.id)
            assertEquals(audio.absolutePath, migrated.pendingChunks("legacy").single().file!!.absolutePath)
        } finally {
            migrated.close()
        }
        val reopened = SqliteRecordingOutbox(context, name)
        try {
            assertNull(reopened.sessions().single().ownerKey)
            assertEquals(audio.absolutePath, reopened.pendingChunks("legacy").single().file!!.absolutePath)
            var uploadCalls = 0
            val gateway = object : RecordingsGateway {
                override val ownerKey = "new-pairing"
                override suspend fun accepting() = true
                override suspend fun start(session: OutboxSession) { uploadCalls++ }
                override suspend fun putChunk(chunk: OutboxChunk) { uploadCalls++ }
                override suspend fun finish(sessionId: String, chunkCount: Int, endedAt: String) { uploadCalls++ }
                override suspend fun delete(sessionId: String) = error("unexpected delete")
                override suspend fun recent(limit: Int) = error("not used")
                override suspend fun speakers(sessionId: String) = error("not used")
                override suspend fun setSpeaker(sessionId: String, speaker: Int, mapping: dev.omnesis.android.transport.dto.SpeakerMapping) = error("not used")
                override suspend fun addParticipant(sessionId: String, participant: dev.omnesis.android.transport.dto.NewParticipant) = error("not used")
                override suspend fun removeParticipant(sessionId: String, key: String) = error("not used")
                override suspend fun searchPeople(query: String, limit: Int) = error("not used")
            }
            assertTrue(RecordingUploader(reopened, gateway).drain() is RecordingUploader.Result.Retry)
            assertEquals(0, uploadCalls)
            assertTrue(audio.exists())
            assertEquals(1, reopened.pendingChunks("legacy").size)
        } finally {
            reopened.close()
            context.deleteDatabase(name)
            audio.delete()
        }
    }

    @Test fun anAcknowledgedChunkLeavesWithItsFile() = runTest {
        outbox.addSession(session("a"))
        val file = audioFile()
        outbox.addChunk(chunk("a", 0, file))
        outbox.ackChunk("a", 0)
        assertTrue(outbox.pendingChunks("a").isEmpty())
        assertFalse(file.exists())
        outbox.markFinished("a")
        assertTrue(outbox.sessions().single().finished)
    }

    @Test fun anEarlierChunkFiledLateDoesNotMoveTheFiledMarkBack() = runTest {
        outbox.addSession(session("a"))
        outbox.addChunk(chunk("a", 1, null))
        outbox.addChunk(chunk("a", 0, null))
        val stored = outbox.sessions().single()
        assertEquals(2, stored.chunksFiled)
        assertEquals("2026-03-02T09:02:00Z", stored.filedUntil)
    }

    @Test fun refusingKeepsTheAudioAndRemovingDropsIt() = runTest {
        outbox.addSession(session("a"))
        outbox.addSession(session("b"))
        val a = audioFile()
        val b = audioFile()
        outbox.addChunk(chunk("a", 0, a))
        outbox.addChunk(chunk("b", 0, b))

        outbox.markRefused("a", "chunk 0 is past the recording's declared chunk count")
        assertTrue(a.exists())
        assertEquals(1, outbox.pendingChunks("a").size)
        assertEquals("chunk 0 is past the recording's declared chunk count", outbox.sessions().first { it.id == "a" }.refusal)

        outbox.remove("b")
        assertFalse(b.exists())
        outbox.remove("a")
        assertFalse(a.exists())
        assertTrue(outbox.sessions().isEmpty())
    }
}
