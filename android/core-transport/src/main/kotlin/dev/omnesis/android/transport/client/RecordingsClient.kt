// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.FinishRecordingBody
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.RecordingChunkAckDto
import dev.omnesis.android.transport.dto.RecordingChunkMetadata
import dev.omnesis.android.transport.dto.RecordingParticipantDto
import dev.omnesis.android.transport.dto.RecordingParticipantsResponse
import dev.omnesis.android.transport.dto.RecordingSpeakerDto
import dev.omnesis.android.transport.dto.RecordingSpeakersResponse
import dev.omnesis.android.transport.dto.RecordingStatusDto
import dev.omnesis.android.transport.dto.RecordingSummaryDto
import dev.omnesis.android.transport.dto.RecordingsListResponse
import dev.omnesis.android.transport.dto.SpeakerMapping
import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.KnownVoicesStatus
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingOverviewAnswer
import dev.omnesis.android.transport.dto.RecordingRestoreReview
import dev.omnesis.android.transport.dto.RecordingSuggestion
import dev.omnesis.android.transport.dto.RecordingSuggestions
import dev.omnesis.android.transport.dto.SelfVoiceStatus
import dev.omnesis.android.transport.dto.StartRecordingBody
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.StepUpConfirm
import dev.omnesis.android.transport.http.delete
import dev.omnesis.android.transport.http.deleteJsonSegments
import dev.omnesis.android.transport.http.deleteSegments
import dev.omnesis.android.transport.http.getBytes
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.postBody
import dev.omnesis.android.transport.http.postJson
import dev.omnesis.android.transport.http.postJsonSegments
import dev.omnesis.android.transport.http.postJsonSegmentsDiscarding
import dev.omnesis.android.transport.http.putBodySegments
import dev.omnesis.android.transport.http.putJsonSegments
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.time.Duration
import kotlinx.serialization.encodeToString
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * The gateway's recorded-conversation routes (experimental; a gateway without
 * them answers 404). Every call is idempotent, so an outbox may repeat any of
 * them after a lost reply.
 */
class RecordingsClient(private val http: GatewayHttp) : RecordingLibrary {
    /** `POST /recordings` — 201 for a new session, 200 for a retry. 409 `DICTATION_DISABLED` when transcription is off. */
    suspend fun start(body: StartRecordingBody): RecordingStatusDto = http.postJson("recordings", body)

    /**
     * `PUT /recordings/:id/chunks/:seq` — one chunk; [audio] is null for a silent one.
     * 404 when the session is unknown, 409 when [seq] lies past a finished session's count.
     */
    suspend fun putChunk(
        id: String,
        seq: Int,
        metadata: RecordingChunkMetadata,
        audio: File?,
        audioMimeType: String?,
    ): RecordingChunkAckDto =
        http.putBodySegments(
            listOf("recordings", id, "chunks", seq.toString()),
            chunkBody(metadata, audio, audioMimeType),
            CHUNK_UPLOAD_TIMEOUT,
        )

    /** `POST /recordings/:id/finish` — idempotent; 409 when a different count was declared. */
    suspend fun finish(id: String, body: FinishRecordingBody): RecordingStatusDto =
        http.postJsonSegments(listOf("recordings", id, "finish"), body)

    suspend fun status(id: String): RecordingStatusDto = http.getPrivateJson(listOf("recordings", id))

    /** `DELETE /recordings/:id` — the session, its chunks and its document. */
    override suspend fun delete(id: String) = http.deleteSegments(listOf("recordings", id))

    /** `GET /recordings?limit=` — the gateway's most recent recordings, newest first. */
    suspend fun list(limit: Int): List<RecordingSummaryDto> =
        http.getPrivateJson<RecordingsListResponse>(listOf("recordings"), mapOf("limit" to limit.toString()))
            .recordings

    /**
     * `GET /recordings/:id/speakers` — who spoke, with how long and a few lines each,
     * and who was present without a turn. No speakers when the gateway did not tell
     * them apart; 404 for an unknown recording.
     */
    suspend fun speakers(id: String): RecordingSpeakersResponse =
        http.getPrivateJson(listOf("recordings", id, "speakers"))

    /**
     * `POST /recordings/:id/participants` — add someone who was present without a
     * speaking turn; answers the participants. 400 for an unknown person id.
     */
    suspend fun addParticipant(id: String, participant: NewParticipant): List<RecordingParticipantDto> =
        http.postJsonSegments<JsonObject, RecordingParticipantsResponse>(
            listOf("recordings", id, "participants"),
            participant.toJson(),
        ).participants

    /** `DELETE /recordings/:id/participants/:key` — answers the participants left. */
    suspend fun removeParticipant(id: String, key: String): List<RecordingParticipantDto> =
        http.deleteJsonSegments<RecordingParticipantsResponse>(listOf("recordings", id, "participants", key))
            .participants

    /**
     * `PUT /recordings/:id/speakers/:n` — say who speaker [speaker] is; answers the
     * recording's speakers as they now stand. 404 for an unknown speaker, 400 for an
     * unknown person id.
     */
    suspend fun setSpeaker(id: String, speaker: Int, mapping: SpeakerMapping): List<RecordingSpeakerDto> =
        http.putJsonSegments<JsonObject, RecordingSpeakersResponse>(
            listOf("recordings", id, "speakers", speaker.toString()),
            mapping.toJson(),
        ).speakers

    override suspend fun detail(id: String): RecordingDetail = http.getPrivateJson(listOf("recordings", id, "chunks"))

    override suspend fun chunkAudio(id: String, seq: Int): ByteArray =
        http.getBytes(listOf("recordings", id, "chunks", seq.toString(), "audio"), "audio/*", noStore = true)

    override suspend fun setTitle(id: String, title: String, conversation: Int?): RecordingOverview {
        val target = if (conversation == null) emptyList() else listOf("conversations", conversation.toString())
        return http.putJsonSegments<JsonObject, RecordingOverviewAnswer>(
            listOf("recordings", id) + target + "title",
            buildJsonObject { put("title", title) },
        ).recording
    }

    override suspend fun suggestions(id: String, conversation: Int?): List<RecordingSuggestion> =
        http.getPrivateJson<RecordingSuggestions>(
            listOf("recordings", id, "suggestions"),
            conversation?.let { mapOf("conversation" to it.toString()) }.orEmpty(),
        ).suggestions

    override suspend fun dismissSuggestion(id: String, key: String) =
        http.postJsonSegmentsDiscarding(
            listOf("recordings", id, "suggestions", "dismiss"),
            buildJsonObject { put("key", key) },
        )

    override suspend fun selfVoice(): SelfVoiceStatus = http.getPrivateJson(listOf("recordings", "self-voice"))

    override suspend fun enrolSelfVoice(clip: VoiceClip): SelfVoiceStatus =
        http.putBodySegments(listOf("recordings", "self-voice"), clipBody(clip), ENROLMENT_TIMEOUT)

    override suspend fun deleteSelfVoice(device: String?) =
        http.delete("recordings/self-voice", device?.let { mapOf("device" to it) }.orEmpty())

    override suspend fun knownVoices(): KnownVoicesStatus = http.getPrivateJson(listOf("recordings", "voices"))

    override suspend fun enrolKnownVoice(clip: VoiceClip, who: NewParticipant, voiceId: String?): KnownVoice {
        val fields = buildMap {
            when (who) {
                is NewParticipant.Person -> put("personId", who.personId)
                is NewParticipant.Name -> put("name", who.name)
            }
            voiceId?.let { put("voiceId", it) }
        }
        return http.postBody("recordings/voices", clipBody(clip, fields), ENROLMENT_TIMEOUT)
    }

    override suspend fun deleteKnownVoice(id: String) = http.deleteSegments(listOf("recordings", "voices", id))

    override suspend fun restoreReview(): RecordingRestoreReview =
        http.getPrivateJson(listOf("admin", "recordings", "restore-review"))

    override suspend fun resumeRestored(version: String, confirm: StepUpConfirm) {
        val body = buildJsonObject { put("version", version) }.toString().toRequestBody("application/json".toMediaType())
        val request = http.newRequest(http.urlForSegments(listOf("admin", "recordings", "restore-review", "resume")))
            .apply { GatewayStepUp.APP_HEADERS.forEach { (name, value) -> header(name, value) } }
            .post(body)
            .build()
        GatewayStepUp(http, confirm).send(request)
    }

    companion object {
        /** Reading a clip takes the gateway longer than an ordinary request. */
        private val ENROLMENT_TIMEOUT: Duration = Duration.ofMinutes(2)

        private fun clipBody(clip: VoiceClip, fields: Map<String, String> = emptyMap()): MultipartBody =
            MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .apply { fields.forEach { (name, value) -> addFormDataPart(name, value) } }
                .addFormDataPart("audio", clip.filename, clip.audio.toRequestBody(clip.contentType.toMediaType()))
                .build()

        /** A chunk is about a minute of compressed audio; a slow uplink still gets it through. */
        val CHUNK_UPLOAD_TIMEOUT: Duration = Duration.ofMinutes(2)

        fun chunkBody(metadata: RecordingChunkMetadata, audio: File?, audioMimeType: String?): MultipartBody =
            MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("chunk", OmnesisJson.encodeToString(metadata))
                .apply {
                    if (audio != null) {
                        val type = (audioMimeType ?: "application/octet-stream").toMediaType()
                        addFormDataPart("audio", audio.name, audio.asRequestBody(type))
                    }
                }
                .build()
    }
}
