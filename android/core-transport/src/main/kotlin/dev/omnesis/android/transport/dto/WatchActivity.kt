// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * A watch as an activity row names it: the agent's own condition and the label it gave the
 * watch. Null on a row whose watch no longer exists.
 */
@Serializable
data class WatchActivityWatch(
    val watchId: String = "",
    val condition: String = "",
    val label: String? = null,
)

/** The connection an activity row belongs to, named as the Answer audit names its caller. */
@Serializable
data class WatchActivityConnection(
    val grantId: String? = null,
    val externalAgent: PrivacyExternalAgentIdentity = PrivacyExternalAgentIdentity(),
)

/** What a watch call was about, as the gateway's ledger recorded it. */
@Serializable
data class WatchActivityCallSubject(
    val watchId: String? = null,
    val webhookId: String? = null,
    val allWatches: Boolean? = null,
    val paused: Boolean? = null,
    val instructionsChange: Boolean? = null,
    val compiling: Boolean? = null,
)

/**
 * One row of `GET /admin/watch/agents/activity`: a watch call an agent made, a delivery Omnesis
 * made to it, a firing nothing was sent for, what became of a firing, or the owner's decision on
 * a change an agent asked for. One flat shape, because every kind shares the identity, the time
 * and the agent, and each fills only its own fields.
 *
 * [kind] is one of [KNOWN_KINDS]: the page decoder drops a row of any other kind, so a newer
 * gateway's new row never fails the page.
 */
@Serializable
data class WatchAgentActivity(
    val id: String = "",
    val at: Long = 0,
    val kind: String = "",
    val connection: WatchActivityConnection = WatchActivityConnection(),
    val watch: WatchActivityWatch? = null,
    // call
    val method: String? = null,
    val outcome: String? = null,
    val subject: WatchActivityCallSubject? = null,
    val webhookHost: String? = null,
    // delivery
    val deliveryKind: String? = null,
    val channel: String? = null,
    val status: String? = null,
    val attempts: Int? = null,
    val settledAt: Long? = null,
    val lastError: String? = null,
    // delivery, unsent, outcome, decision
    val watchId: String? = null,
    val firingId: String? = null,
    val subscriptionId: String? = null,
    // outcome
    val reason: String? = null,
    // decision
    val decision: String? = null,
) {
    companion object {
        val KNOWN_KINDS = setOf("call", "delivery", "unsent", "outcome", "decision")
    }
}

/** The cursor page info every paged admin list carries. */
@Serializable
data class WatchActivityPageInfo(
    val hasMore: Boolean = false,
    val limit: Int = 0,
    val nextCursor: String? = null,
)

@Serializable
data class WatchAgentActivityPage(
    @Serializable(with = WatchAgentActivityListSerializer::class)
    val items: List<WatchAgentActivity> = emptyList(),
    val pageInfo: WatchActivityPageInfo = WatchActivityPageInfo(),
) {
    /** The cursor of the next page, only while the gateway says there is one. */
    val nextCursor: String? get() = pageInfo.nextCursor?.takeIf { pageInfo.hasMore && it.isNotBlank() }
}

/**
 * Reads each row on its own and keeps only the rows this build can say something about: a row of
 * an unknown kind, or one that is not an object of the expected shape, is dropped, never fatal to
 * the rest of the page.
 */
object WatchAgentActivityListSerializer : KSerializer<List<WatchAgentActivity>> {
    private val delegate = ListSerializer(WatchAgentActivity.serializer())
    override val descriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): List<WatchAgentActivity> {
        val input = decoder as? JsonDecoder ?: return delegate.deserialize(decoder)
        val array = input.decodeJsonElement() as? JsonArray ?: return emptyList()
        return array.mapNotNull { element -> decodeRow(input, element) }
    }

    private fun decodeRow(input: JsonDecoder, element: JsonElement): WatchAgentActivity? {
        val row = element as? JsonObject ?: return null
        val kind = (row["kind"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (kind !in WatchAgentActivity.KNOWN_KINDS) return null
        return runCatching { input.json.decodeFromJsonElement(WatchAgentActivity.serializer(), row) }
            .getOrNull()
            ?.takeIf { it.id.isNotBlank() }
    }

    override fun serialize(encoder: Encoder, value: List<WatchAgentActivity>) {
        delegate.serialize(encoder, value)
    }
}
