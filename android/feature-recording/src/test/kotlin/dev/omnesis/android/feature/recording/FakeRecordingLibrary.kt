// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.RecordingLibrary
import dev.omnesis.android.transport.client.VoiceClip
import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.KnownVoicesStatus
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingRestoreReview
import dev.omnesis.android.transport.dto.RecordingSuggestion
import dev.omnesis.android.transport.dto.SelfVoiceProfile
import dev.omnesis.android.transport.dto.SelfVoiceStatus
import dev.omnesis.android.transport.http.StepUpConfirm

/** The gateway's recordings in memory. What is null or empty answers 404, as a gateway without the route does. */
class FakeRecordingLibrary : RecordingLibrary {
    val calls = mutableListOf<String>()
    var detail: RecordingDetail? = null
    var suggestions: Map<Int?, List<RecordingSuggestion>>? = null
    var mine: SelfVoiceStatus? = null
    var known: KnownVoicesStatus? = null
    val reviews = ArrayDeque<() -> RecordingRestoreReview>()

    /** Thrown by the next call that changes something. */
    var refusal: Exception? = null

    private fun change(call: String) {
        calls += call
        refusal?.let {
            refusal = null
            throw it
        }
    }

    override suspend fun detail(id: String) = detail ?: throw GatewayException.NotFound()

    override suspend fun chunkAudio(id: String, seq: Int) = byteArrayOf(seq.toByte())

    override suspend fun delete(id: String) = change("delete $id")

    override suspend fun setTitle(id: String, title: String, conversation: Int?): RecordingOverview {
        change("title $conversation $title")
        val renamed = checkNotNull(detail).recording.copy(title = title)
        detail = detail?.copy(recording = renamed)
        return renamed
    }

    override suspend fun suggestions(id: String, conversation: Int?) =
        suggestions?.get(conversation).orEmpty().also { if (suggestions == null) throw GatewayException.NotFound() }

    override suspend fun dismissSuggestion(id: String, key: String) {
        change("dismiss $key")
        suggestions = suggestions?.mapValues { (_, rows) -> rows.filterNot { it.key == key } }
    }

    override suspend fun selfVoice() = mine ?: throw GatewayException.NotFound()

    override suspend fun enrolSelfVoice(clip: VoiceClip): SelfVoiceStatus {
        change("enrol mine ${clip.audio.size}")
        val profile = SelfVoiceProfile(deviceId = "phone")
        return checkNotNull(mine).copy(profile = profile, profiles = listOf(profile)).also { mine = it }
    }

    override suspend fun deleteSelfVoice(device: String?) = change("delete mine $device")

    override suspend fun knownVoices() = known ?: throw GatewayException.NotFound()

    override suspend fun enrolKnownVoice(clip: VoiceClip, who: NewParticipant, voiceId: String?): KnownVoice {
        change("enrol $who $voiceId")
        return KnownVoice(voiceId ?: "new", name = "Maya")
    }

    override suspend fun deleteKnownVoice(id: String) = change("delete voice $id")

    override suspend fun restoreReview(): RecordingRestoreReview {
        calls += "review"
        return (reviews.removeFirstOrNull() ?: throw GatewayException.NotFound()).invoke()
    }

    override suspend fun resumeRestored(version: String, confirm: StepUpConfirm) = change("resume $version")

    fun access(pairing: String = "home") =
        RecordingLibraryAccess(this, deviceId = "phone", pairing = pairing) { _, _ -> error("no page was asked for") }
}
