// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.descriptors.nullable
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * A Claude scheduled task an agent supplied as its watch's destination, as the watch request
 * shows it: the task's trigger id and the connection allowed to ask Omnesis about each firing.
 * Never the task's token.
 *
 * While [awaitingOwner] is true the task receives nothing; approving the request with the task
 * confirms it in the same decision.
 */
data class PrivacyWatchTaskDestination(
    /** The watch the task is the destination of. */
    val watchId: String,
    /** The task's trigger id, as Claude shows it. */
    val triggerId: String,
    /** Whether it still waits for the owner to confirm it. */
    val awaitingOwner: Boolean,
    /** The connection allowed to ask about the watch's firings. */
    val askGrantId: String? = null,
    /** That connection's name, as Access lists it; null when it is gone. */
    val askConnectionName: String? = null,
    /**
     * The watch hook that is this task, which removing it names so a task confirmed meanwhile
     * stays; null from a gateway that predates it.
     */
    val hookId: String? = null,
)

/**
 * Reads `deliverTo` tolerantly: a destination this build cannot read — a kind it does not know,
 * or a malformed one — reads as none rather than failing the whole request. A gateway that
 * predates it omits it.
 */
object PrivacyWatchTaskDestinationSerializer : KSerializer<PrivacyWatchTaskDestination?> {
    override val descriptor: SerialDescriptor =
        buildClassSerialDescriptor("dev.omnesis.android.transport.dto.PrivacyWatchTaskDestination").nullable

    override fun deserialize(decoder: Decoder): PrivacyWatchTaskDestination? {
        val value = (decoder as JsonDecoder).decodeJsonElement() as? JsonObject ?: return null
        fun text(key: String): String? = (value[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (text("kind") != CLAUDE_TASK) return null
        val watchId = text("watchId")?.takeIf { it.isNotBlank() } ?: return null
        val triggerId = text("triggerId")?.takeIf { it.isNotBlank() } ?: return null
        val awaitingOwner =
            (value["awaitingOwner"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: return null
        return PrivacyWatchTaskDestination(
            watchId = watchId,
            triggerId = triggerId,
            awaitingOwner = awaitingOwner,
            askGrantId = text("askGrantId"),
            askConnectionName = text("askConnectionName"),
            hookId = text("hookId"),
        )
    }

    override fun serialize(encoder: Encoder, value: PrivacyWatchTaskDestination?) {
        val element = value?.let { task ->
            buildJsonObject {
                put("kind", CLAUDE_TASK)
                put("watchId", task.watchId)
                put("triggerId", task.triggerId)
                put("awaitingOwner", task.awaitingOwner)
                task.askGrantId?.let { put("askGrantId", it) }
                task.askConnectionName?.let { put("askConnectionName", it) }
                task.hookId?.let { put("hookId", it) }
            }
        } ?: JsonNull
        (encoder as JsonEncoder).encodeJsonElement(element)
    }

    private const val CLAUDE_TASK = "claude_task"
}

/**
 * Approves the Claude task a watch request shows in the same decision as the watch, with the
 * connection the request names as the one allowed to ask. Sent only for a request that shows a
 * task waiting, which only a gateway that understands it shows.
 */
@Serializable
data class SubscriptionTaskConfirmation(val askGrantId: String? = null)

@Serializable
data class WatchAskConnection(val grantId: String, val name: String)

/** The webhook or Claude task a watch's firings go to before any other route. Never its credential. */
@Serializable
data class WatchHook(
    val id: String,
    val watchId: String = "",
    /** `signed` or `claude_task`. */
    val format: String,
    val suppliedBy: String = "",
    val awaitingOwner: Boolean = false,
    val triggerId: String? = null,
    val askGrantId: String? = null,
    val host: String? = null,
    val url: String? = null,
    /** Firings stopped going here after a day of failures, until the owner saves it again. */
    val suspended: Boolean = false,
    /** Epoch milliseconds of the last accepted delivery. */
    val lastDeliveryAt: Long? = null,
    val lastError: String? = null,
    /** The secret replaced within the last day still signs beside the new one. */
    val previousSecretSigning: Boolean = false,
)

@Serializable
data class WatchHookResponse(
    val hook: WatchHook? = null,
    val askConnections: List<WatchAskConnection> = emptyList(),
) {
    fun pendingTask(watchId: String): PrivacyWatchTaskDestination? {
        val task = hook ?: return null
        if (task.watchId != watchId || task.format != "claude_task" || task.suppliedBy != "agent" ||
            !task.awaitingOwner || task.id.isBlank() || task.triggerId.isNullOrBlank()
        ) return null
        return PrivacyWatchTaskDestination(
            watchId, task.triggerId, awaitingOwner = true, askGrantId = task.askGrantId,
            askConnectionName = askConnections.firstOrNull { it.grantId == task.askGrantId }?.name,
            hookId = task.id,
        )
    }
}

/** What a watch request says about the Claude task its agent supplied. */
data class PrivacyWatchTaskCopy(val explanation: String, val asker: String, val state: String) {
    companion object {
        fun of(task: PrivacyWatchTaskDestination) = PrivacyWatchTaskCopy(
            explanation = "Each firing fires the Claude task ${task.triggerId}. The task is told the watch " +
                "and firing ids only, and asks Omnesis about the firing through one connection.",
            asker = "Asks Omnesis through ${task.askConnectionName ?: "this watch's connection"}.",
            state = if (task.awaitingOwner) {
                "Approving the watch confirms the task. Until then it receives nothing."
            } else {
                "Confirmed."
            },
        )
    }
}
