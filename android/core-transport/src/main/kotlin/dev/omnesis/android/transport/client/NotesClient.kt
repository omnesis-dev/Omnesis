// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareNote
import dev.omnesis.android.transport.dto.ShareReceipt
import dev.omnesis.android.transport.dto.EnrichShare
import dev.omnesis.android.transport.http.getBytes
import dev.omnesis.android.transport.http.postJsonSegments
import dev.omnesis.android.transport.dto.NotesDayDto
import dev.omnesis.android.transport.dto.NotesHistoryDto
import dev.omnesis.android.transport.dto.NotesProvenanceDto
import dev.omnesis.android.transport.dto.EditNoteBody
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.deleteSegments
import dev.omnesis.android.transport.http.decodeBody
import dev.omnesis.android.transport.dto.CreateNoteBody
import dev.omnesis.android.transport.dto.NoteEntryDto
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.VoiceNoteAcceptedDto
import dev.omnesis.android.transport.dto.VoiceNoteBody
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.postBody
import dev.omnesis.android.transport.http.postJson
import java.io.File
import java.time.Duration
import kotlinx.serialization.encodeToString
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Client for the gateway's quick-capture `/notes` surface ("Tell Omnesis").
 * Auth is the standard device bearer token. Older gateways 404 every route,
 * which [GatewayHttp] maps to `GatewayException.NotFound`.
 */
class NotesClient(private val http: GatewayHttp) {

    /** Classifies an utterance without saving a note or submitting a question. */
    suspend fun routeCapture(text: String): CaptureRouteResponse =
        http.postJson("watch/capture/route", CaptureRouteBody(text))

    /**
     * Transcribes a voice capture without creating a note. [locale] is the speaker's
     * locale tag (`en-GB`, `en_GB`); its language rides as the transcriber's hint.
     */
    suspend fun transcribeCapture(audio: File, mimeType: String, locale: String? = null): String? {
        val query = transcriptionLanguage(locale)?.let { mapOf("language" to it) }.orEmpty()
        val response: CaptureTranscriptResponse = try {
            http.postBody("watch/capture/transcribe", audio.asRequestBody(mimeType.toMediaType()), VOICE_UPLOAD_TIMEOUT, query)
        } catch (_: dev.omnesis.android.transport.GatewayException.NotFound) {
            // Gateways predating Watch capture expose the same authenticated transcriber here.
            http.postBody("inference/transcribe", audio.asRequestBody(mimeType.toMediaType()), VOICE_UPLOAD_TIMEOUT, query)
        }
        return response.text?.takeIf { response.available }
    }

    /** `POST /notes` — capture one note; returns the stored entry (201). */
    suspend fun create(body: CreateNoteBody): NoteEntryDto =
        http.postJson("notes", body)

    /**
     * `POST /notes/voice` — capture a note with the audio it was dictated
     * from; the gateway saves it at once (202) and replaces its text with its own
     * transcript later. Idempotent per [VoiceNoteBody.id]. A gateway that
     * predates the route answers 404; one with dictation switched
     * off 409 `DICTATION_DISABLED`; one without a runnable transcriber 503
     * `TRANSCRIBER_UNAVAILABLE`. All surface as [dev.omnesis.android.transport.GatewayException].
     */
    suspend fun createVoice(note: VoiceNoteBody, audio: File, audioMimeType: String): VoiceNoteAcceptedDto =
        http.postBody("notes/voice", voiceNoteBody(note, audio, audioMimeType), VOICE_UPLOAD_TIMEOUT)

    /** File field numbers refer to positions in the entire manifest, including links and text. */
    suspend fun share(note: ShareNote, files: Map<Int, File>): ShareReceipt {
        val body = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("note", OmnesisJson.encodeToString(note))
        note.items.forEachIndexed { index, item ->
            if (item is ShareItem.Attachment) {
                // Provider filenames belong in JSON only, never in headers or local file paths.
                body.addFormDataPart("item$index", "item$index", files.getValue(index).asRequestBody(item.mimeType.toMediaType()))
            }
        }
        return http.postBody("notes/share", body.build(), VOICE_UPLOAD_TIMEOUT)
    }

    suspend fun shareReceipt(id: String, summary: Boolean = false): ShareReceipt =
        http.getPrivateJson(listOf("notes", "share", id), if (summary) mapOf("summary" to "1") else emptyMap())

    suspend fun enrichShare(id: String, request: EnrichShare): ShareReceipt =
        http.postJsonSegments(listOf("notes", "share", id, "enrich"), request)

    suspend fun shareOriginal(id: String, index: Int): ByteArray =
        http.getBytes(listOf("notes", "share", id, "original", index.toString()), "*/*", noStore = true)

    suspend fun day(day: String): NotesDayDto = http.getPrivateJson(listOf("notes"), mapOf("day" to day))

    suspend fun history(cursor: String? = null): NotesHistoryDto =
        http.getPrivateJson(listOf("notes", "history"), buildMap {
            put("limit", "25")
            cursor?.let { put("cursor", it) }
        })

    /** `GET /notes/provenance` — [day] is `YYYY-MM-DD`. Older gateways 404. */
    suspend fun provenance(day: String, timeZone: String): NotesProvenanceDto =
        http.getPrivateJson(listOf("notes", "provenance"), mapOf("day" to day, "timeZone" to timeZone))

    suspend fun edit(id: String, text: String): NoteEntryDto {
        val body = OmnesisJson.encodeToString(EditNoteBody(text))
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        return decodeBody(http.execute(http.newRequest(http.urlForSegments(listOf("notes", id))).patch(body).build()))
    }

    suspend fun delete(id: String) = http.deleteSegments(listOf("notes", id))

    companion object {
        /** Minutes of audio over a phone's uplink outlast the ordinary API timeout. */
        val VOICE_UPLOAD_TIMEOUT: Duration = Duration.ofMinutes(3)

        /** The language subtag of a locale tag written with either separator, or null without one. */
        fun transcriptionLanguage(locale: String?): String? =
            locale?.split('-', '_')?.firstOrNull()?.trim()?.lowercase()?.takeIf { tag ->
                tag.length in 2..3 && tag.all { it in 'a'..'z' }
            }

        /** The multipart body: a `note` JSON part, then the `audio` file part. */
        fun voiceNoteBody(note: VoiceNoteBody, audio: File, audioMimeType: String): MultipartBody =
            MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("note", OmnesisJson.encodeToString(note))
                .addFormDataPart("audio", audio.name, audio.asRequestBody(audioMimeType.toMediaType()))
                .build()
    }
}

@kotlinx.serialization.Serializable
private data class CaptureRouteBody(val text: String)

@kotlinx.serialization.Serializable
data class CaptureRouteResponse(val route: String)

@kotlinx.serialization.Serializable
private data class CaptureTranscriptResponse(val available: Boolean, val text: String? = null)
