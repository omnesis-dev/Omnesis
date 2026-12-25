// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/*
 * What the gateway keeps about recorded conversations beyond who spoke (`/recordings`). Read one
 * field at a time (`LenientJson.kt`): a gateway that says less costs only that line.
 */

/** One conversation split out of an all-day recording. */
data class RecordingConversation(
    val number: Int,
    val title: String,
    /** Whether the owner gave it this title, rather than its time. */
    val titled: Boolean = false,
    /** Epoch milliseconds, as every instant here. */
    val startedAt: Long? = null,
    val endedAt: Long? = null,
    val documentId: String? = null,
)

/** One recorded conversation with how far the gateway has got. */
data class RecordingOverview(
    val id: String,
    val title: String,
    val startedAt: Long? = null,
    val durationMs: Long = 0,
    /** `recording`, `transcribing` or `done`; anything else reads as unknown. */
    val state: String = "done",
    /** How many chunks the device declared; null while it records. */
    val chunkCount: Int? = null,
    val chunks: RecordingChunkCountsDto = RecordingChunkCountsDto(),
    val documentId: String? = null,
    val conversations: List<RecordingConversation> = emptyList(),
    /** Automatic work on it waits for the owner's review of a restored backup. */
    val reviewRequired: Boolean = false,
)

/** One uploaded stretch of a recording. */
data class RecordingChunk(
    val seq: Int,
    val startedAt: Long? = null,
    val durationMs: Long = 0,
    /** `pending`, `transcribed`, `failed` or `silent`. */
    val status: String = "transcribed",
    val interrupted: Boolean = false,
    /** Whether the gateway still keeps its audio. */
    val audio: Boolean = false,
    /** When kept audio is deleted. */
    val audioDeletedAt: Long? = null,
) {
    /** Whether the gateway serves its audio: kept, and no longer waiting to be transcribed. */
    val playable: Boolean get() = audio && status != "pending"
}

/** `GET /recordings/:id/chunks`. */
@Serializable(with = RecordingDetailSerializer::class)
data class RecordingDetail(val recording: RecordingOverview, val chunks: List<RecordingChunk> = emptyList())

object RecordingDetailSerializer : ReadOnlyJson<RecordingDetail>("RecordingDetail", { json ->
    val body = json.asObject ?: JsonObject(emptyMap())
    RecordingDetail(recordingOverview(body["recording"].asObject ?: JsonObject(emptyMap())), body.list("chunks", ::recordingChunk))
})

/** The recording as `PUT …/title` answers it. */
@Serializable(with = RecordingOverviewSerializer::class)
internal data class RecordingOverviewAnswer(val recording: RecordingOverview)

internal object RecordingOverviewSerializer : ReadOnlyJson<RecordingOverviewAnswer>("RecordingOverviewAnswer", { json ->
    RecordingOverviewAnswer(recordingOverview(json.asObject ?: JsonObject(emptyMap())))
})

private fun recordingOverview(row: JsonObject): RecordingOverview {
    val counts = row["chunks"].asObject
    return RecordingOverview(
        id = row.text("id").orEmpty(),
        title = row.text("title").orEmpty(),
        startedAt = row.instant("startedAt"),
        durationMs = row.long("durationMs") ?: 0,
        state = row.text("state").orEmpty(),
        chunkCount = row.int("chunkCount"),
        chunks = RecordingChunkCountsDto(
            received = counts?.int("received") ?: 0,
            pending = counts?.int("pending") ?: 0,
            transcribed = counts?.int("transcribed") ?: 0,
            failed = counts?.int("failed") ?: 0,
            silent = counts?.int("silent") ?: 0,
        ),
        documentId = row.text("documentId"),
        conversations = row.list("conversations") { conversation ->
            conversation.int("n")?.let { number ->
                RecordingConversation(
                    number = number,
                    title = conversation.text("title").orEmpty(),
                    titled = conversation.flag("titled"),
                    startedAt = conversation.instant("startedAt"),
                    endedAt = conversation.instant("endedAt"),
                    documentId = conversation.text("documentId"),
                )
            }
        },
        reviewRequired = row.flag("reviewRequired"),
    )
}

private fun recordingChunk(row: JsonObject): RecordingChunk? = row.int("seq")?.let { seq ->
    RecordingChunk(
        seq = seq,
        startedAt = row.instant("startedAt"),
        durationMs = row.long("durationMs") ?: 0,
        status = row.text("status").orEmpty(),
        interrupted = row.flag("interrupted"),
        audio = row.flag("audio"),
        audioDeletedAt = row.instant("audioDeletedAt"),
    )
}

/** Something the owner's calendar suggests about a recording. */
data class RecordingSuggestion(
    val key: String,
    /** `person` or `title`. */
    val kind: String,
    val personId: String? = null,
    val name: String? = null,
    /** The event that names the person. */
    val evidence: String? = null,
    val title: String? = null,
)

@Serializable(with = RecordingSuggestionsSerializer::class)
internal data class RecordingSuggestions(val suggestions: List<RecordingSuggestion>)

internal object RecordingSuggestionsSerializer : ReadOnlyJson<RecordingSuggestions>("RecordingSuggestions", { json ->
    RecordingSuggestions(
        json.asObject?.list("suggestions") { row ->
            val key = row.text("key")
            val kind = row.text("kind")
            if (key == null || kind == null) {
                null
            } else {
                RecordingSuggestion(key, kind, row.text("personId"), row.text("name"), row.text("evidence"), row.text("title"))
            }
        }.orEmpty(),
    )
})

/** How much speech an enrolment needs when the gateway does not say. */
const val DEFAULT_VOICE_SPEECH_MS = 20_000L

/** The owner's voice as one device enrolled it. */
data class SelfVoiceProfile(
    /** Null for the one enrolled in the web portal. */
    val deviceId: String? = null,
    val deviceName: String? = null,
    val enrolledAt: Long? = null,
    val speechMs: Long = 0,
    /** False once the gateway compares voices with another model. */
    val current: Boolean = true,
)

/** `GET /recordings/self-voice`. */
@Serializable(with = SelfVoiceStatusSerializer::class)
data class SelfVoiceStatus(
    /** `match` when the gateway names the owner by their voice. */
    val setting: String = "match",
    /** Whether the gateway can tell voices apart now. */
    val ready: Boolean = true,
    val minSpeechMs: Long = DEFAULT_VOICE_SPEECH_MS,
    /** The voice this device enrolled. */
    val profile: SelfVoiceProfile? = null,
    val profiles: List<SelfVoiceProfile> = emptyList(),
)

object SelfVoiceStatusSerializer : ReadOnlyJson<SelfVoiceStatus>("SelfVoiceStatus", { json ->
    val body = json.asObject ?: JsonObject(emptyMap())
    SelfVoiceStatus(
        setting = body.text("setting").orEmpty(),
        ready = body.flag("ready"),
        minSpeechMs = body.long("minSpeechMs") ?: DEFAULT_VOICE_SPEECH_MS,
        profile = body["profile"].asObject?.let(::selfVoiceProfile),
        profiles = body.list("profiles", ::selfVoiceProfile),
    )
})

private fun selfVoiceProfile(row: JsonObject) = SelfVoiceProfile(
    deviceId = row.text("deviceId"),
    deviceName = row.text("deviceName"),
    enrolledAt = row.instant("enrolledAt"),
    speechMs = row.long("speechMs") ?: 0,
    current = row["current"] == null || row.flag("current"),
)

/** Another person's enrolled voice. */
@Serializable(with = KnownVoiceSerializer::class)
data class KnownVoice(
    val id: String,
    val personId: String? = null,
    val name: String? = null,
    val enrolledAt: Long? = null,
    val current: Boolean = true,
)

object KnownVoiceSerializer : ReadOnlyJson<KnownVoice>("KnownVoice", { json ->
    json.asObject?.let(::knownVoice) ?: throw kotlinx.serialization.SerializationException("a voice without an id")
})

/** `GET /recordings/voices`. */
@Serializable(with = KnownVoicesStatusSerializer::class)
data class KnownVoicesStatus(
    val setting: String = "match",
    val ready: Boolean = true,
    val minSpeechMs: Long = DEFAULT_VOICE_SPEECH_MS,
    val voices: List<KnownVoice> = emptyList(),
)

object KnownVoicesStatusSerializer : ReadOnlyJson<KnownVoicesStatus>("KnownVoicesStatus", { json ->
    val body = json.asObject ?: JsonObject(emptyMap())
    KnownVoicesStatus(
        setting = body.text("setting").orEmpty(),
        ready = body.flag("ready"),
        minSpeechMs = body.long("minSpeechMs") ?: DEFAULT_VOICE_SPEECH_MS,
        voices = body.list("voices", ::knownVoice),
    )
})

private fun knownVoice(row: JsonObject): KnownVoice? = row.text("id")?.let { id ->
    KnownVoice(
        id = id,
        personId = row.text("personId"),
        name = row.text("name"),
        enrolledAt = row.instant("enrolledAt"),
        current = row["current"] == null || row.flag("current"),
    )
}

/**
 * `GET /admin/recordings/restore-review`: what automatic work on restored recordings would do
 * once the owner lets it go on. Read strictly: the owner agrees to exactly these choices.
 */
@Serializable
data class RecordingRestoreReview(
    val reviewRequired: Boolean,
    val hasPendingChunks: Boolean,
    val keepAudioDays: Int,
    /** The assigned transcription model; null when none is. */
    val transcriberAssignment: String?,
    /** `off`, `local` or `replay`. */
    val speakers: String,
    /** Names these choices; resuming with a stale one is refused. */
    val version: String,
) {
    /** Waiting audio cannot be transcribed until a model is assigned. */
    val needsModel: Boolean get() = hasPendingChunks && transcriberAssignment == null
}
