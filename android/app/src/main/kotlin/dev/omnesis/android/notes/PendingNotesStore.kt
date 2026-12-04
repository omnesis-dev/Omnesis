// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

/**
 * The time zone a note was captured in: its IANA [id] and the offset from UTC in force
 * there at the capture instant. The gateway files the note under the day and time its
 * author saw, wherever the gateway itself runs.
 */
data class CaptureZone(val id: String, val utcOffsetSeconds: Int) {
    companion object {
        /**
         * [zone] as it stood at [instant], or null when its id is not one the gateway
         * accepts: a fixed offset such as `GMT+02:00`, or a legacy alias outside the
         * `Area/Location` form. The gateway rejects a note whose zone it cannot resolve,
         * so such a note goes without a zone.
         */
        fun at(instant: Instant, zone: ZoneId): CaptureZone? {
            val id = zone.id
            if (!accepted(id)) return null
            return CaptureZone(id, zone.rules.getOffset(instant).totalSeconds)
        }

        /**
         * The zone a relaying device captured in, as it reported it: its [id] and the
         * offset it observed. Null under the rule [at] applies, and for an id this
         * phone's zone database does not know or an offset no zone has; the capture
         * then falls back to the phone's own zone.
         */
        fun relayed(id: String, utcOffsetSeconds: Int): CaptureZone? {
            if (!accepted(id) || utcOffsetSeconds !in OFFSET_RANGE) return null
            if (id !in ZoneId.getAvailableZoneIds()) return null
            return CaptureZone(id, utcOffsetSeconds)
        }

        private fun accepted(id: String): Boolean = id == "UTC" || id.contains('/')

        /** The widest offset from UTC the gateway accepts: eighteen hours either way. */
        private val OFFSET_RANGE = -64_800..64_800
    }
}

/**
 * One captured note waiting for a reachable gateway. [capturedAt] is the
 * original capture time (ISO 8601). [noteId] is the client-generated UUID sent
 * as the gateway's idempotency key — persisted with the row so a drain retried
 * after process death reuses it and can't create a duplicate entry.
 */
data class PendingNote(
    val id: Long,
    val noteId: String,
    val text: String,
    val capturedAt: String,
    val surface: String,
    /** Last failed gateway delivery attempt, or null when captured while unpaired. */
    val lastAttemptAt: String? = null,
    /** Sanitized, user-safe reason for the most recent delivery failure. */
    val lastFailure: String? = null,
    /** Failed redelivery attempts after the note first entered the queue. */
    val retryCount: Int = 0,
    /**
     * The audio the note was dictated from, delivered with it for the gateway to
     * transcribe; null for a typed note. [text] is then the phone's transcript, possibly
     * empty.
     */
    val audio: VoiceNoteAudio? = null,
    /** The device language tag recorded with a voice note, for the transcriber's hint. */
    val language: String? = null,
    val taskId: String? = null,
    /** Where the clock stood at capture; null for a zone the gateway would not accept. */
    val zone: CaptureZone? = null,
    /** Immutable capture destination; null is unowned and never adopted automatically. */
    val ownerKey: String? = null,
    /** Recovery copies never enter an automatic delivery queue. */
    val recoveryOnly: Boolean = false,
)

/** Ownership holds need attention immediately; other notes after one failed retry or five minutes. */
internal fun pendingNoteNeedsAttention(note: PendingNote, now: Instant = Instant.now()): Boolean {
    if (note.recoveryOnly || note.ownerKey == null || note.lastFailure == NotesRepository.ORIGINAL_PAIRING_NOTE) return true
    if (note.retryCount > 0) return true
    val captured = runCatching { Instant.parse(note.capturedAt) }.getOrNull() ?: return true
    return !captured.isAfter(now) && Duration.between(captured, now) >= PENDING_WARNING_AGE
}

internal const val PENDING_WARNING_AGE_MS = 300_000L // PARITY:tell-omnesis-pending-warning-ms
internal val PENDING_WARNING_AGE: Duration = Duration.ofMillis(PENDING_WARNING_AGE_MS)

/**
 * Durable local buffer for quick-capture notes that couldn't reach the gateway
 * (offline, gateway down). Hand-rolled `SQLiteOpenHelper`, matching
 * `ActivityTransitionBuffer` — this codebase has zero Room/DataStore usage, and
 * a captured thought must survive a process kill, so an in-memory queue or a
 * prefs blob is the wrong shape. Rows keep the original `capturedAt`, so a note
 * drained hours later still lands on the day/time it was spoken.
 *
 * `_id` (`AUTOINCREMENT`) is the drain order: oldest first, never reused.
 */
class PendingNotesStore(context: Context) {

    private val helper: SQLiteOpenHelper = object : SQLiteOpenHelper(context, DB_NAME, null, 8) {
        override fun onCreate(db: SQLiteDatabase) {
            db.execSQL(
                """CREATE TABLE $TABLE (
                    $COL_ID INTEGER PRIMARY KEY AUTOINCREMENT,
                    $COL_NOTE_ID TEXT NOT NULL,
                    $COL_TEXT TEXT NOT NULL,
                    $COL_CAPTURED_AT TEXT NOT NULL,
                    $COL_SURFACE TEXT NOT NULL,
                    $COL_LAST_ATTEMPT_AT TEXT,
                    $COL_LAST_FAILURE TEXT,
                    $COL_RETRY_COUNT INTEGER NOT NULL DEFAULT 0,
                    $COL_AUDIO_PATH TEXT,
                    $COL_AUDIO_MIME TEXT,
                    $COL_LANGUAGE TEXT,
                    $COL_TASK_ID TEXT,
                    $COL_TIME_ZONE_ID TEXT,
                    $COL_UTC_OFFSET_SECONDS INTEGER,
                    $COL_RECORDING_ID TEXT,
                    $COL_OWNER_KEY TEXT,
                    $COL_RECOVERY_ONLY INTEGER NOT NULL DEFAULT 0
                )""",
            )
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
            if (oldVersion < 2) {
                // v1 rows predate the idempotency key: add the column and
                // backfill each row with a fresh UUID (stable from here on).
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_NOTE_ID TEXT NOT NULL DEFAULT ''")
                db.query(TABLE, arrayOf(COL_ID), "$COL_NOTE_ID = ''", null, null, null, null).use { cursor ->
                    while (cursor.moveToNext()) {
                        val rowId = cursor.getLong(0)
                        db.execSQL(
                            "UPDATE $TABLE SET $COL_NOTE_ID = ? WHERE $COL_ID = ?",
                            arrayOf(UUID.randomUUID().toString(), rowId.toString()),
                        )
                    }
                }
            }
            if (oldVersion < 3) {
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_LAST_ATTEMPT_AT TEXT")
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_LAST_FAILURE TEXT")
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_RETRY_COUNT INTEGER NOT NULL DEFAULT 0")
            }
            if (oldVersion < 4) {
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_AUDIO_PATH TEXT")
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_AUDIO_MIME TEXT")
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_LANGUAGE TEXT")
            }
            if (oldVersion < 5) {
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_TASK_ID TEXT")
            }
            if (oldVersion < 6) {
                // Rows queued without a zone stay without one: the zone the phone is in
                // when they are delivered is not the one they were captured in.
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_TIME_ZONE_ID TEXT")
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_UTC_OFFSET_SECONDS INTEGER")
            }
            if (oldVersion < 7) {
                // No longer read or written: it named the recording a removed wearable's
                // marked moment came from. It stays so the schema keeps its version.
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_RECORDING_ID TEXT")
            }
            // Existing rows do not prove which gateway captured them.
            if (oldVersion < 8) {
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_OWNER_KEY TEXT")
                db.execSQL("ALTER TABLE $TABLE ADD COLUMN $COL_RECOVERY_ONLY INTEGER NOT NULL DEFAULT 0")
            }
        }
    }

    suspend fun insert(
        noteId: String,
        text: String,
        capturedAt: String,
        surface: String,
        lastAttemptAt: String? = null,
        lastFailure: String? = null,
        audio: VoiceNoteAudio? = null,
        language: String? = null,
        taskId: String? = null,
        zone: CaptureZone? = null,
        ownerKey: String? = null,
        recoveryOnly: Boolean = false,
    ): Unit =
        withContext(Dispatchers.IO) {
            val values = ContentValues().apply {
                put(COL_OWNER_KEY, ownerKey)
                put(COL_RECOVERY_ONLY, if (recoveryOnly) 1 else 0)
                put(COL_NOTE_ID, noteId)
                put(COL_TEXT, text)
                put(COL_CAPTURED_AT, capturedAt)
                put(COL_SURFACE, surface)
                put(COL_LAST_ATTEMPT_AT, lastAttemptAt)
                put(COL_LAST_FAILURE, lastFailure)
                put(COL_AUDIO_PATH, audio?.file?.absolutePath)
                put(COL_AUDIO_MIME, audio?.mimeType)
                put(COL_LANGUAGE, language)
                put(COL_TASK_ID, taskId)
                put(COL_TIME_ZONE_ID, zone?.id)
                put(COL_UTC_OFFSET_SECONDS, zone?.utcOffsetSeconds)
            }
            helper.writableDatabase.insertOrThrow(TABLE, null, values)
            Unit
        }

    /** Every buffered note, oldest first. */
    suspend fun readAll(): List<PendingNote> = withContext(Dispatchers.IO) {
        val rows = mutableListOf<PendingNote>()
        helper.readableDatabase.query(
            TABLE,
            arrayOf(
                COL_ID,
                COL_NOTE_ID,
                COL_TEXT,
                COL_CAPTURED_AT,
                COL_SURFACE,
                COL_LAST_ATTEMPT_AT,
                COL_LAST_FAILURE,
                COL_RETRY_COUNT,
                COL_AUDIO_PATH,
                COL_AUDIO_MIME,
                COL_LANGUAGE,
                COL_TASK_ID,
                COL_TIME_ZONE_ID,
                COL_UTC_OFFSET_SECONDS,
                COL_OWNER_KEY,
                COL_RECOVERY_ONLY,
            ),
            null,
            null,
            null,
            null,
            "$COL_ID ASC",
        ).use { cursor ->
            val recoveryIdx = cursor.getColumnIndexOrThrow(COL_RECOVERY_ONLY)
            val ownerIdx = cursor.getColumnIndexOrThrow(COL_OWNER_KEY)
            val taskIdx = cursor.getColumnIndexOrThrow(COL_TASK_ID)
            val idIdx = cursor.getColumnIndexOrThrow(COL_ID)
            val noteIdIdx = cursor.getColumnIndexOrThrow(COL_NOTE_ID)
            val textIdx = cursor.getColumnIndexOrThrow(COL_TEXT)
            val capturedIdx = cursor.getColumnIndexOrThrow(COL_CAPTURED_AT)
            val surfaceIdx = cursor.getColumnIndexOrThrow(COL_SURFACE)
            val attemptIdx = cursor.getColumnIndexOrThrow(COL_LAST_ATTEMPT_AT)
            val failureIdx = cursor.getColumnIndexOrThrow(COL_LAST_FAILURE)
            val retryIdx = cursor.getColumnIndexOrThrow(COL_RETRY_COUNT)
            val audioIdx = cursor.getColumnIndexOrThrow(COL_AUDIO_PATH)
            val mimeIdx = cursor.getColumnIndexOrThrow(COL_AUDIO_MIME)
            val languageIdx = cursor.getColumnIndexOrThrow(COL_LANGUAGE)
            val zoneIdx = cursor.getColumnIndexOrThrow(COL_TIME_ZONE_ID)
            val offsetIdx = cursor.getColumnIndexOrThrow(COL_UTC_OFFSET_SECONDS)
            while (cursor.moveToNext()) {
                rows += PendingNote(
                    ownerKey = if (cursor.isNull(ownerIdx)) null else cursor.getString(ownerIdx),
                    recoveryOnly = cursor.getInt(recoveryIdx) != 0,
                    id = cursor.getLong(idIdx),
                    noteId = cursor.getString(noteIdIdx),
                    text = cursor.getString(textIdx),
                    capturedAt = cursor.getString(capturedIdx),
                    surface = cursor.getString(surfaceIdx),
                    lastAttemptAt = if (cursor.isNull(attemptIdx)) null else cursor.getString(attemptIdx),
                    lastFailure = if (cursor.isNull(failureIdx)) null else cursor.getString(failureIdx),
                    retryCount = cursor.getInt(retryIdx),
                    audio = if (cursor.isNull(audioIdx) || cursor.isNull(mimeIdx)) {
                        null
                    } else {
                        VoiceNoteAudio(File(cursor.getString(audioIdx)), cursor.getString(mimeIdx),
                            ownerKey = if (cursor.isNull(ownerIdx)) null else cursor.getString(ownerIdx))
                    },
                    language = if (cursor.isNull(languageIdx)) null else cursor.getString(languageIdx),
                    taskId = if (cursor.isNull(taskIdx)) null else cursor.getString(taskIdx),
                    zone = if (cursor.isNull(zoneIdx) || cursor.isNull(offsetIdx)) {
                        null
                    } else {
                        CaptureZone(cursor.getString(zoneIdx), cursor.getInt(offsetIdx))
                    },
                )
            }
        }
        rows
    }

    /** Records a failed redelivery without exposing transport details or response bodies. */
    suspend fun recordRetryFailure(id: Long, attemptedAt: String, reason: String): Unit =
        withContext(Dispatchers.IO) {
            helper.writableDatabase.execSQL(
                """UPDATE $TABLE
                   SET $COL_LAST_ATTEMPT_AT = ?, $COL_LAST_FAILURE = ?,
                       $COL_RETRY_COUNT = $COL_RETRY_COUNT + 1
                   WHERE $COL_ID = ?""",
                arrayOf<Any>(attemptedAt, reason, id),
            )
        }

    /** Retain a permanently refused voice capture for explicit recovery, never another automatic send. */
    suspend fun markRecoveryOnly(id: Long, attemptedAt: String, reason: String): Unit = withContext(Dispatchers.IO) {
        helper.writableDatabase.execSQL(
            "UPDATE $TABLE SET $COL_RECOVERY_ONLY = 1, $COL_LAST_ATTEMPT_AT = ?, $COL_LAST_FAILURE = ? WHERE $COL_ID = ?",
            arrayOf<Any>(attemptedAt, reason, id),
        )
    }

    /** Deletes one drained (or user-discarded) note. */
    suspend fun delete(id: Long): Unit = withContext(Dispatchers.IO) {
        helper.writableDatabase.delete(TABLE, "$COL_ID = ?", arrayOf(id.toString()))
        Unit
    }

    internal fun close() = helper.close()

    private companion object {
        const val DB_NAME = "omnesis_pending_notes.db"
        const val TABLE = "pending_notes"
        const val COL_ID = "_id"
        const val COL_NOTE_ID = "note_id"
        const val COL_TEXT = "text"
        const val COL_CAPTURED_AT = "captured_at"
        const val COL_SURFACE = "surface"
        const val COL_LAST_ATTEMPT_AT = "last_attempt_at"
        const val COL_LAST_FAILURE = "last_failure"
        const val COL_RETRY_COUNT = "retry_count"
        const val COL_AUDIO_PATH = "audio_path"
        const val COL_AUDIO_MIME = "audio_mime"
        const val COL_LANGUAGE = "language"
        const val COL_TASK_ID = "task_id"
        const val COL_TIME_ZONE_ID = "captured_time_zone_id"
        const val COL_UTC_OFFSET_SECONDS = "captured_utc_offset_seconds"
        const val COL_RECORDING_ID = "recording_id"
        const val COL_OWNER_KEY = "owner_key"
        const val COL_RECOVERY_ONLY = "recovery_only"
    }
}
