// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/**
 * The transcript of an answer's agent turn while it runs. Mirrors
 * `PrivacyLiveAnswerTranscript` in `@omnesis/types/privacy`.
 *
 * [messages] has the shape of [PrivacyAnswerAgentTrace.messages] and stays raw
 * JSON for the same reason: a part this client cannot read is skipped when
 * pairing tool calls. The gateway holds this in memory only until the turn's
 * trace is stored; from then on the exchange carries the stored trace.
 */
@Serializable
data class PrivacyLiveAnswerTranscript(
    val taskId: String = "",
    /** `running`, or `done` once the turn is over. */
    val state: String = "running",
    val startedAt: Long = 0,
    val finishedAt: Long? = null,
    /** The model running the turn; null until the turn reaches it. */
    val provider: String? = null,
    val model: String? = null,
    val messages: List<JsonElement> = emptyList(),
    /** Observable parts left out to stay within the transcript's bounds. */
    val omittedParts: Int = 0,
)

/** `event: begin` — the turn reached its model. */
@Serializable
data class PrivacyLiveAnswerBegin(
    val provider: String? = null,
    val model: String? = null,
)

/**
 * `event: messages` — every message from index [from] on is replaced by
 * [messages], which may be fewer or more than were there.
 */
@Serializable
data class PrivacyLiveAnswerMessages(
    val from: Int = 0,
    val messages: List<JsonElement> = emptyList(),
    val omittedParts: Int = 0,
)

/** `event: done` — the turn is over and the exchange carries its stored trace. */
@Serializable
data class PrivacyLiveAnswerDone(val finishedAt: Long? = null)
