// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.notes

import android.util.Log
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.NotesClient
import dev.omnesis.android.transport.dto.CreateNoteBody
import dev.omnesis.android.transport.dto.VoiceNoteBody
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** The `/notes` client + device identity of the active pairing; null while unpaired. */
data class NotesGateway(
    val client: NotesClient,
    val deviceId: String?,
    val ownerKey: String? = null,
    val isCurrent: () -> Boolean = { true },
)

/** Why a capture landed in the offline queue instead of on the gateway. */
enum class QueueReason {
    /** No destination was established; retained locally without automatic adoption. */
    UNPAIRED,

    /** Only the original capture pairing may receive this note. */
    PAIRING_CHANGED,

    /** Explicit recovery/export only; automatic retry cannot deliver this capture. */
    RECOVERY_ONLY,

    /** Gateway unavailable — syncs once delivery can resume. */
    UNREACHABLE,

    /** Credentials were rejected; the original gateway/device pairing must be restored. */
    UNAUTHORIZED,

    /** The gateway answered but does not expose `/notes` (404) — syncs after an upgrade. */
    FEATURE_OFF,
}

/** Result of a capture save: posted straight to the gateway, or queued for a later drain. */
sealed interface CaptureOutcome {
    data object Posted : CaptureOutcome
    data class Queued(val reason: QueueReason) : CaptureOutcome
}

/** How a drain of the offline queue ended, for whoever decides whether to try again unprompted. */
enum class DrainOutcome {
    /**
     * Nothing is left that another attempt could deliver on its own: the queue is empty,
     * or what remains waits on the user — pairing, pairing again, a gateway upgrade, or a
     * note the gateway rejected.
     */
    SETTLED,

    /** The gateway could not be reached or failed transiently; the remainder is worth retrying. */
    RETRY_LATER,
}

/**
 * A capture made on another device and relayed to this phone. It keeps the moment it
 * was captured there, and [noteId] (a UUID) is its idempotency key, so every copy of
 * the relay saves one note.
 */
data class RelayedCapture(
    val noteId: String,
    val capturedAt: Instant,
    /** The zone that device captured in; null when it reported none the gateway would accept. */
    val zone: CaptureZone? = null,
    /** The language tag that device recorded a voice note under; null when it named none. */
    val language: String? = null,
    /** The relaying capture's immutable destination; null must stay unowned. */
    val ownerKey: String? = null,
    /** Retain locally before any network attempt, e.g. an unknown or refused relay recording. */
    val holdForRecovery: Boolean = false,
)

/**
 * The single owner of quick-capture note flow: online saves POST `/notes`
 * directly; retryable transport failures — and a 404 from a gateway with the
 * feature off — fall into the durable [PendingNotesStore], drained oldest-first
 * whenever the app starts/foregrounds, right before the next capture save, and from
 * the background: [requestBackgroundDrain] is called whenever notes are left waiting
 * on nothing but a reachable gateway. Queued notes keep their original `capturedAt`,
 * capture time zone and idempotency key.
 *
 * Captures snapshot their gateway/device owner before any suspension; retries
 * keep it across process death. A different pairing never adopts queued data.
 * Captured clients are fenced before and after each request and local acknowledgement.
 *
 * A note captured with [VoiceNoteAudio] goes to `POST /notes/voice` instead, queued
 * with its audio when the gateway cannot be reached. A gateway that cannot transcribe
 * voice notes (404 / 409 / 503 / 413) gets the phone's transcript when one exists.
 * Audio is deleted only after voice or text delivery is acknowledged. Without a
 * transcript, temporary refusals keep it queued; permanent refusals keep it for recovery.
 */
class NotesRepository(
    private val store: PendingNotesStore,
    private val gateway: () -> NotesGateway?,
    private val now: () -> Instant = Instant::now,
    private val audioFiles: VoiceNoteFiles? = null,
    private val language: () -> String = { Locale.getDefault().toLanguageTag() },
    private val timeZone: () -> ZoneId = ZoneId::systemDefault,
    private val requestBackgroundDrain: () -> Unit = {},
) {

    private val drainMutex = Mutex()

    private val _pending = MutableStateFlow<List<PendingNote>>(emptyList())

    /** The queued (not-yet-synced) notes, oldest first, for diagnostics and warning state. */
    val pending: StateFlow<List<PendingNote>> = _pending.asStateFlow()

    /** Snapshot before capture or relay admission, never after an asynchronous operation. */
    fun currentOwnerKey(): String? = gateway()?.takeIf { it.isCurrent() }?.ownerKey

    private class PairingChanged : Exception()
    private enum class Delivery { SENT, HELD, RETRY_LATER }

    private fun requireOwner(g: NotesGateway, ownerKey: String?) {
        if (ownerKey == null || g.ownerKey != ownerKey || !g.isCurrent()) throw PairingChanged()
    }

    /**
     * Save one captured note. Drains any backlog first (best effort — this
     * direct save can still reach the gateway before older queued rows do; the
     * gateway orders entries by their `capturedAt`, not arrival), then posts
     * this note with a fresh idempotency key. Retryable transport failures,
     * including auth trouble and server errors, queue. A missing pairing uses
     * [QueueReason.UNPAIRED]. Auth failures use
     * [QueueReason.UNAUTHORIZED], while connectivity/server failures use
     * [QueueReason.UNREACHABLE]; a 404 from an older gateway without the
     * `/notes` surface queues as [QueueReason.FEATURE_OFF]. Only
     * deterministic typed-note rejections (400/413/422) propagate so the caller
     * can explain them. Refused voice captures keep their bytes for recovery.
     *
     * With [audio], [text] is the phone's transcript and may be empty; see the class
     * notes for delivery. Without a usable phone transcript, refused audio stays
     * local for a later transcriber or explicit recovery.
     *
     * [relayed] replaces the fresh idempotency key, capture time, time zone and voice
     * note language with the ones the note was given where it was captured. This phone's
     * zone and language stand in for the two that device did not report.
     */
    suspend fun capture(
        text: String,
        surface: String,
        audio: VoiceNoteAudio? = null,
        taskId: String? = null,
        relayed: RelayedCapture? = null,
        ownerKey: String? = when {
            audio != null -> audio.ownerKey
            relayed != null -> relayed.ownerKey
            else -> currentOwnerKey()
        },
    ): CaptureOutcome {
        val normalizedText = text.trim()
        if (audio == null) require(normalizedText.isNotEmpty()) { "Note text must not be empty" }
        require(normalizedText.length <= MAX_TEXT_LENGTH) {
            "Too long — notes are capped at $MAX_TEXT_LENGTH characters. Shorten it and try again."
        }
        audio?.let {
            requireNotNull(audioFiles) { "voice notes need an audio folder" }.retainForCapture(it)
        }
        val capturedGateway = gateway()?.takeIf { it.isCurrent() }
        val captureOwner = when {
            audio != null && audio.ownerKey != ownerKey -> null
            relayed != null && relayed.ownerKey != ownerKey -> null
            else -> ownerKey
        }
        val capturedInstant = relayed?.capturedAt ?: now()
        val capturedAt = capturedInstant.toString()
        val capturedZone = relayed?.zone ?: CaptureZone.at(capturedInstant, timeZone())
        val noteId = relayed?.noteId ?: UUID.randomUUID().toString()
        if (relayed?.holdForRecovery != true && captureOwner != null && capturedGateway != null &&
            capturedGateway.ownerKey == captureOwner && capturedGateway.isCurrent()) {
            try {
                drainUsing(capturedGateway)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // Draining the same owner's backlog is best effort.
            }
        }
        val ownedAudio = audio?.let {
            requireNotNull(audioFiles) { "voice notes need an audio folder" }.adopt(it, noteId)
        }
        val noteLanguage = ownedAudio?.let { relayed?.language ?: language() }
        suspend fun hold(reason: QueueReason, failure: String, recoveryOnly: Boolean = false, attemptedAt: String? = null): CaptureOutcome.Queued {
            enqueue(
                noteId,
                normalizedText,
                capturedAt,
                surface,
                taskId = taskId,
                lastAttemptAt = attemptedAt,
                lastFailure = failure,
                audio = ownedAudio,
                language = noteLanguage,
                zone = capturedZone,
                ownerKey = captureOwner,
                recoveryOnly = recoveryOnly,
            )
            return queued(reason)
        }
        if (relayed?.holdForRecovery == true)
            return hold(QueueReason.RECOVERY_ONLY, RECOVERY_NOTE, recoveryOnly = true)
        val g = capturedGateway ?: return hold(
            if (captureOwner == null) QueueReason.UNPAIRED else QueueReason.PAIRING_CHANGED,
            heldReason(captureOwner, null) ?: ORIGINAL_PAIRING_NOTE,
        )
        if (captureOwner == null || captureOwner != g.ownerKey || !g.isCurrent())
            return hold(QueueReason.PAIRING_CHANGED, heldReason(captureOwner, currentOwnerKey()) ?: ORIGINAL_PAIRING_NOTE)
        try {
            if (ownedAudio != null) {
                try {
                    requireOwner(g, captureOwner)
                    g.client.createVoice(
                        VoiceNoteBody(
                            id = noteId,
                            text = normalizedText,
                            capturedAt = capturedAt,
                            surface = surface,
                            deviceId = g.deviceId,
                            language = noteLanguage,
                            taskId = taskId,
                            capturedTimeZoneId = capturedZone?.id,
                            capturedUtcOffsetSeconds = capturedZone?.utcOffsetSeconds,
                        ),
                        ownedAudio.file,
                        ownedAudio.mimeType,
                    )
                    requireOwner(g, captureOwner)
                    ownedAudio.file.delete()
                    return CaptureOutcome.Posted
                } catch (error: GatewayException) {
                    requireOwner(g, captureOwner)
                    when {
                        error.refusesVoiceNotes() -> {
                            if (normalizedText.isEmpty()) {
                                if (error is GatewayException.ServerError && error.status == 413)
                                    return hold(QueueReason.RECOVERY_ONLY, RECOVERY_NOTE, recoveryOnly = true, attemptedAt = now().toString())
                                val reason = if (error is GatewayException.ServerError && error.status == 503)
                                    QueueReason.UNREACHABLE else QueueReason.FEATURE_OFF
                                return hold(reason, failureReason(error), attemptedAt = now().toString())
                            }
                            Log.i(TAG, "Gateway did not take a voice note's audio; saving the phone's transcript")
                        }
                        error.isDeterministicNoteRejection() -> {
                            return hold(QueueReason.RECOVERY_ONLY, RECOVERY_NOTE, recoveryOnly = true, attemptedAt = now().toString())
                        }
                        else -> {
                            Log.i(TAG, "Gateway did not accept a voice note; queuing it captured at $capturedAt")
                            enqueue(
                                noteId,
                                normalizedText,
                                capturedAt,
                                surface,
                                taskId = taskId,
                                lastAttemptAt = now().toString(),
                                lastFailure = failureReason(error),
                                audio = ownedAudio,
                                language = noteLanguage,
                                zone = capturedZone,
                                ownerKey = captureOwner,
                            )
                            return queued(error.queueReason())
                        }
                    }
                }
            }
            return try {
                requireOwner(g, captureOwner)
                g.client.create(
                    CreateNoteBody(
                        text = normalizedText,
                        id = noteId,
                        capturedAt = capturedAt,
                        surface = surface,
                        deviceId = g.deviceId,
                        taskId = taskId,
                        capturedTimeZoneId = capturedZone?.id,
                        capturedUtcOffsetSeconds = capturedZone?.utcOffsetSeconds,
                    ),
                )
                requireOwner(g, captureOwner)
                ownedAudio?.file?.delete()
                CaptureOutcome.Posted
            } catch (error: GatewayException) {
                requireOwner(g, captureOwner)
                if (error.isDeterministicNoteRejection()) {
                    if (ownedAudio != null)
                        return hold(QueueReason.RECOVERY_ONLY, RECOVERY_NOTE, recoveryOnly = true, attemptedAt = now().toString())
                    throw error
                }
                val reason = error.queueReason()
                Log.i(TAG, "Gateway did not accept quick capture; queuing note captured at $capturedAt")
                enqueue(
                    noteId,
                    normalizedText,
                    capturedAt,
                    surface,
                    taskId = taskId,
                    lastAttemptAt = now().toString(),
                    lastFailure = failureReason(error),
                    audio = ownedAudio,
                    language = noteLanguage,
                    zone = capturedZone,
                    ownerKey = captureOwner,
                )
                queued(reason)
            }
        } catch (_: PairingChanged) {
            return hold(QueueReason.PAIRING_CHANGED, ORIGINAL_PAIRING_NOTE)
        }
    }

    /** A note that waits only for the gateway to be reachable is retried without the app open. */
    private fun queued(reason: QueueReason): CaptureOutcome.Queued {
        if (reason == QueueReason.UNREACHABLE) requestBackgroundDrain()
        return CaptureOutcome.Queued(reason)
    }

    /**
     * Push every queued note to the gateway, oldest first, deleting each row
     * only after its POST succeeds. The drain is at-least-once (process death
     * between the POST and the delete re-posts the note next time), but
     * retries are duplicate-safe: each row's persisted [PendingNote.noteId]
     * rides as the POST's idempotency key, so a re-post returns the stored
     * entry instead of creating a second one. A retryable failure stops the
     * drain (nothing else will get through either), and so does a 404 —
     * the whole `/notes` surface is off, so hammering every row is pointless;
     * both leave the remainder queued for the next attempt (app
     * start/foreground, the next capture save, or the background drain a
     * [DrainOutcome.RETRY_LATER] asks for). Auth trouble and other
     * retryable transport failures also stop the drain. Deterministic per-note
     * failures (400/413/422) skip just that row and keep draining the rest, so
     * one rejected note can't wedge the queue; the row stays queued and the
     * diagnostic dialog's discard action remains the manual escape.
     * No-op while unpaired.
     *
     * Every caller — foreground, capture, background worker — goes through the one
     * [drainMutex] and reads the queue only once it holds it, so two drains never post
     * the same row concurrently or count one failure twice.
     */
    suspend fun drain(): DrainOutcome = drainUsing(null)

    private suspend fun drainUsing(capturedGateway: NotesGateway?): DrainOutcome {
        val outcome = drainMutex.withLock { drainUnlocked(capturedGateway) }
        if (outcome == DrainOutcome.RETRY_LATER) requestBackgroundDrain()
        return outcome
    }

    private suspend fun drainUnlocked(capturedGateway: NotesGateway?): DrainOutcome {
        sweepOrphanAudioUnlocked()
        val g = (capturedGateway ?: gateway())?.takeIf { it.isCurrent() } ?: run {
            refreshPendingUnlocked()
            return DrainOutcome.SETTLED
        }
        val queued = store.readAll()
        if (queued.isEmpty()) {
            _pending.value = emptyList()
            return DrainOutcome.SETTLED
        }
        var drained = 0
        var outcome = DrainOutcome.SETTLED
        for (note in queued) {
            if (note.recoveryOnly || heldReason(note.ownerKey, g.ownerKey) != null) continue
            try {
                requireOwner(g, note.ownerKey)
                when (deliverQueued(g, note)) {
                    Delivery.HELD -> continue
                    Delivery.RETRY_LATER -> {
                        outcome = DrainOutcome.RETRY_LATER
                        continue
                    }
                    Delivery.SENT -> Unit
                }
                requireOwner(g, note.ownerKey)
            } catch (_: PairingChanged) {
                break
            } catch (error: GatewayException) {
                if (!g.isCurrent()) break
                store.recordRetryFailure(note.id, now().toString(), failureReason(error))
                if (error.isDeterministicNoteRejection()) {
                    Log.i(TAG, "Drain skipping a note the gateway rejected: ${error.message}")
                    continue
                }
                Log.i(TAG, "Drain stopped after $drained/${queued.size} notes: ${failureReason(error)}")
                if (error.queueReason() == QueueReason.UNREACHABLE) outcome = DrainOutcome.RETRY_LATER
                break
            }
            deleteRow(note)
            drained++
        }
        if (drained > 0) Log.i(TAG, "Drained $drained queued note(s) to the gateway")
        refreshPendingUnlocked()
        return outcome
    }

    /**
     * Discard a queued (never-synced) note. Serialized with [drain] via the
     * same mutex, so the delete can't race an in-flight drain that already
     * snapshotted the row and would still POST it after the discard.
     */
    suspend fun deletePending(id: Long): Unit = drainMutex.withLock {
        store.readAll().firstOrNull { it.id == id }?.let { deleteRow(it) }
        refreshPendingUnlocked()
    }

    /**
     * Deletes dictation audio no queued note references, left behind by a process that
     * died mid-recording or mid-delivery. Runs with every drain — at each app start and
     * foreground — while the shared audio owner protects new recordings and incoming
     * captures before any suspension. File modification times do not establish custody.
     */
    private suspend fun sweepOrphanAudioUnlocked() {
        val files = audioFiles ?: return
        val referenced = store.readAll().mapNotNull { it.audio?.file?.absolutePath }.toSet()
        withContext(Dispatchers.IO) { files.sweepOrphans(referenced) }
    }

    /**
     * Delivers one queued note or leaves it held/retryable without blocking
     * unrelated typed notes. Audio stays owned by the row until a delivery ACK;
     * a refused sole recording is never discarded as an empty text note.
     */
    private suspend fun deliverQueued(g: NotesGateway, note: PendingNote): Delivery {
        requireOwner(g, note.ownerKey)
        val audio = note.audio?.takeIf { it.file.exists() }
        if (audio != null) {
            try {
                g.client.createVoice(
                    VoiceNoteBody(
                        id = note.noteId,
                        text = note.text,
                        capturedAt = note.capturedAt,
                        surface = note.surface,
                        deviceId = g.deviceId,
                        language = note.language,
                        taskId = note.taskId,
                        capturedTimeZoneId = note.zone?.id,
                        capturedUtcOffsetSeconds = note.zone?.utcOffsetSeconds,
                    ),
                    audio.file,
                    audio.mimeType,
                )
                requireOwner(g, note.ownerKey)
                return Delivery.SENT
            } catch (error: GatewayException) {
                requireOwner(g, note.ownerKey)
                val canUseTranscript = error.refusesVoiceNotes() && note.text.isNotBlank()
                if (error.isDeterministicNoteRejection() && !canUseTranscript) {
                    store.markRecoveryOnly(note.id, now().toString(), RECOVERY_NOTE)
                    return Delivery.HELD
                }
                if (!error.refusesVoiceNotes()) throw error
                if (note.text.isBlank()) {
                    store.recordRetryFailure(note.id, now().toString(), "Gateway can't transcribe voice notes")
                    return if (error is GatewayException.ServerError && error.status == 503)
                        Delivery.RETRY_LATER else Delivery.HELD
                }
            }
        }
        // Audio and transcript both gone: there is nothing left to deliver.
        if (note.text.isBlank()) return Delivery.SENT
        requireOwner(g, note.ownerKey)
        g.client.create(
            CreateNoteBody(
                text = note.text,
                id = note.noteId,
                capturedAt = note.capturedAt,
                surface = note.surface,
                deviceId = g.deviceId,
                taskId = note.taskId,
                capturedTimeZoneId = note.zone?.id,
                capturedUtcOffsetSeconds = note.zone?.utcOffsetSeconds,
            ),
        )
        requireOwner(g, note.ownerKey)
        return Delivery.SENT
    }

    private suspend fun deleteRow(note: PendingNote) {
        store.delete(note.id)
        note.audio?.file?.let { withContext(Dispatchers.IO) { it.delete() } }
    }

    /** Reload from disk without racing a drain's delete-and-publish sequence. */
    suspend fun refreshPending(): Unit = drainMutex.withLock {
        refreshPendingUnlocked()
    }

    private suspend fun refreshPendingUnlocked() {
        val owner = currentOwnerKey()
        _pending.value = store.readAll().map { note ->
            val reason = if (note.recoveryOnly) RECOVERY_NOTE else heldReason(note.ownerKey, owner)
            reason?.let { note.copy(lastFailure = it) } ?: note
        }
    }

    private suspend fun enqueue(
        noteId: String,
        text: String,
        capturedAt: String,
        surface: String,
        lastAttemptAt: String? = null,
        lastFailure: String,
        audio: VoiceNoteAudio? = null,
        language: String? = null,
        taskId: String? = null,
        zone: CaptureZone? = null,
        ownerKey: String? = null,
        recoveryOnly: Boolean = false,
    ) {
        store.insert(noteId, text, capturedAt, surface, lastAttemptAt, lastFailure, audio, language, taskId, zone, ownerKey, recoveryOnly)
        refreshPending()
    }

    companion object {
        private const val TAG = "Omnesis:notes"

        /** Client-side mirror of the gateway's per-note text cap. */
        const val MAX_TEXT_LENGTH = 8192

        const val UNOWNED_NOTE = "No original gateway identity is known. This note stays on this phone; copy its text, save its audio, or discard this local copy."
        const val RECOVERY_NOTE = "Capture kept on this phone for recovery. Copy its text, save its audio, or discard it; Retry leaves it local."
        const val ORIGINAL_PAIRING_NOTE = "Restore this note’s original gateway and device pairing to send it. It stays on this phone."

        fun heldReason(ownerKey: String?, currentOwner: String?): String? = when {
            ownerKey == null -> UNOWNED_NOTE
            ownerKey != currentOwner -> ORIGINAL_PAIRING_NOTE
            else -> null
        }
    }
}

/**
 * The gateway will not transcribe voice notes — too old (404),
 * dictation switched off (409), no runnable transcriber (503) — or not this audio (413).
 * The note itself is still fine as text.
 */
private fun GatewayException.refusesVoiceNotes(): Boolean =
    this is GatewayException.NotFound ||
        (this is GatewayException.ServerError && (status == 409 || status == 503 || status == 413))

/** Only these statuses say that retrying this exact note can never succeed. */
private fun GatewayException.isDeterministicNoteRejection(): Boolean =
    this is GatewayException.ServerError && (status == 400 || status == 413 || status == 422)

private fun GatewayException.queueReason(): QueueReason =
    when (this) {
        is GatewayException.NotFound -> QueueReason.FEATURE_OFF
        is GatewayException.Unauthorized, is GatewayException.Forbidden -> QueueReason.UNAUTHORIZED
        else -> QueueReason.UNREACHABLE
    }

/** Stable, sanitized diagnostic copy: never persist response bodies, URLs, or exception detail. */
private fun failureReason(error: GatewayException): String = when (error) {
    is GatewayException.Network -> "Gateway unreachable"
    is GatewayException.NotFound -> "This gateway version does not support Tell Omnesis"
    is GatewayException.Unauthorized -> "Gateway authorization failed"
    is GatewayException.Forbidden -> "Gateway denied this device"
    is GatewayException.ServerError -> "Gateway returned HTTP ${error.status}"
    is GatewayException.InvalidResponse -> "Gateway returned an invalid response"
    is GatewayException.Decoding -> "Gateway response could not be read"
}
