// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.Serializable

/** The connections agent hosts call through, and the gateway addresses a host may be bound at. */
@Serializable
data class AccessHostIdentity(
    val bindings: List<AccessHostBinding> = emptyList(),
    val audiences: List<String> = emptyList(),
)

/** One connection bound to an agent host: who signs its calls, and the level each of its agents gets. */
@Serializable
data class AccessHostBinding(
    val connectionId: String,
    val issuer: String,
    val audience: String,
    val state: String? = null,
    val agents: List<Agent> = emptyList(),
    val defaults: List<Default> = emptyList(),
) {
    /** One agent of the host acting for one person. No level denies it. */
    @Serializable
    data class Agent(
        val id: String,
        val person: String,
        val agent: String,
        val levelId: String? = null,
        val levelName: String? = null,
        /** Whether its level allows more than the connection's own, which is the most any call gets. */
        val beyondConnection: Boolean? = null,
    )

    /** The level every agent not named gets when it acts for [person]. */
    @Serializable
    data class Default(
        val person: String,
        val levelId: String,
        val levelName: String? = null,
        val beyondConnection: Boolean? = null,
    )

    /** Nothing calls through an expired connection, and it can only be narrowed. */
    val expired: Boolean get() = state == "expired"
}

/** What the gateway found when it read an agent host's published keys. */
@Serializable
data class AccessHostCheck(val ok: Boolean, val keys: Int? = null, val reason: String? = null)

/** Where an agent host receives the watch firings of its agents that registered no webhook of their own. */
@Serializable
data class AccessConnectionHook(
    val url: String,
    val host: String? = null,
    val suspended: Boolean? = null,
    val lastDeliveryAt: Long? = null,
    val lastError: String? = null,
    /** Whether the secret replaced last still signs beside the new one. */
    val previousSecretSigning: Boolean? = null,
)

/** A saved hook. [secret] is present when the gateway made one, and is never answered again. */
@Serializable
data class AccessConnectionHookSaved(val hook: AccessConnectionHook, val secret: String? = null) {
    /** Keeps the secret out of logs. */
    override fun toString() = "AccessConnectionHookSaved(hook=$hook)"
}

@Serializable
data class AccessConnectionHookTest(
    val delivered: Boolean,
    val host: String? = null,
    val status: Int? = null,
    val failure: String? = null,
)
