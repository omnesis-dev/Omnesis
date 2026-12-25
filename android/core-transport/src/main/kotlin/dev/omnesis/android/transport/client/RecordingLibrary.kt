// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.KnownVoicesStatus
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingRestoreReview
import dev.omnesis.android.transport.dto.RecordingSuggestion
import dev.omnesis.android.transport.dto.SelfVoiceStatus
import dev.omnesis.android.transport.http.StepUpConfirm

/** A clip of someone reading aloud, as it is sent to enrol a voice. */
class VoiceClip(val audio: ByteArray, val filename: String, val contentType: String)

/**
 * What the owner does with recordings the gateway keeps: listening to them, titling and deleting
 * them, the voices it recognises, and letting work on restored ones go on. A gateway without one
 * of these routes (they came in v0.9.0, the restore review in v0.10.0) answers 404.
 */
interface RecordingLibrary {
    /** `GET /recordings/:id/chunks` — one recording with its chunks. */
    suspend fun detail(id: String): RecordingDetail

    /** `GET …/chunks/:seq/audio` — a chunk's kept audio, held in memory only. */
    suspend fun chunkAudio(id: String, seq: Int): ByteArray

    /** `DELETE /recordings/:id` — its transcript, chunks and kept audio. */
    suspend fun delete(id: String)

    /** `PUT …/title`, or a conversation's; answers the recording as it now is. */
    suspend fun setTitle(id: String, title: String, conversation: Int? = null): RecordingOverview

    /** `GET …/suggestions` — who and what the calendar says this was. */
    suspend fun suggestions(id: String, conversation: Int? = null): List<RecordingSuggestion>

    suspend fun dismissSuggestion(id: String, key: String)

    suspend fun selfVoice(): SelfVoiceStatus

    /** `PUT /recordings/self-voice` — enrol the owner's voice for this device. */
    suspend fun enrolSelfVoice(clip: VoiceClip): SelfVoiceStatus

    /** This device's enrolled voice, or the one another [device] enrolled (`none`: enrolled with no device). */
    suspend fun deleteSelfVoice(device: String? = null)

    suspend fun knownVoices(): KnownVoicesStatus

    /** `POST /recordings/voices` — enrol someone's voice, or enrol [voiceId] again. */
    suspend fun enrolKnownVoice(clip: VoiceClip, who: NewParticipant, voiceId: String? = null): KnownVoice

    suspend fun deleteKnownVoice(id: String)

    suspend fun restoreReview(): RecordingRestoreReview

    /**
     * `POST /admin/recordings/restore-review/resume` — let automatic work go on with the choices
     * [version] names. 409 when they changed since. A gateway that asks for the owner's passkey
     * has [confirm] show its page.
     */
    suspend fun resumeRestored(version: String, confirm: StepUpConfirm)
}
