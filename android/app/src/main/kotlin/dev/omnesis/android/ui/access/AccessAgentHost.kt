// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*
import java.net.URI

// An agent host's people, agents and levels, as pure state. A host runs many agents and calls through one
// connection for all of them; each agent has its own access level for the person it acts for.

/** One person a binding names, with the agents granted for them and the level their other agents get. */
internal data class AccessHostPerson(
    val person: String, val agents: List<AccessHostBinding.Agent>, val other: AccessHostBinding.Default?,
) {
    /** A default is only set for an email address; one that exists can always be cleared. */
    val offersDefault: Boolean get() = other != null || isPersonEmail(person)
}

/** What the owner is changing on an agent host. */
internal sealed interface AccessHostChange {
    val person: String?
    /** What is chosen now; nothing yet for an agent or a person the owner is about to name. */
    val pick: AccessLevelPick
    val agentName: String?

    /** One agent's level for a person: one already named, or, without an [agent], one the owner names now. */
    data class Agent(val entry: AccessHostPerson? = null, val agent: AccessHostBinding.Agent? = null) : AccessHostChange {
        override val person get() = agent?.person
        override val agentName get() = agent?.agent
        override val pick get() = agent?.let { AccessLevelPick.of(it.levelId) } ?: AccessLevelPick.Unchosen
    }

    /** What a person's other agents get. Without a person, the owner names one now. */
    data class Fallback(override val person: String? = null, val levelId: String? = null) : AccessHostChange {
        override val agentName: String? get() = null
        override val pick get() = if (person == null) AccessLevelPick.Unchosen else AccessLevelPick.of(levelId)
    }
}

/** The agent's id on its host, which is how the owner knows it. */
internal fun hostAgentShortName(agent: String): String = agent.removePrefix("instance:")

internal val AccessHostBinding.people: List<AccessHostPerson>
    get() = (agents.map { it.person } + defaults.map { it.person }).distinct()
        .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { person: String -> person }.thenBy { it })
        .map { person -> AccessHostPerson(person, agents.filter { it.person == person }, defaults.firstOrNull { it.person == person }) }

/** The levels a choice offers. An expired connection only narrows, so it keeps the one already chosen and offers no other. */
internal fun AccessHostBinding.offeredLevels(levels: List<AccessLevelSummary>, current: String?): List<AccessLevelSummary> =
    if (expired) levels.filter { it.id == current } else levels

/** How many agents and defaults of any host get each level, which keeps the gateway from deleting it. */
internal val AccessHostIdentity.levelUses: Map<String, Int>
    get() = bindings.flatMap { binding -> binding.agents.mapNotNull { it.levelId } + binding.defaults.map { it.levelId } }
        .groupingBy { it }.eachCount()

private val PERSON_EMAIL = Regex("^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9-]+(?:\\.[a-z0-9-]+)+$")
private val AGENT_NAME = Regex("^instance:[a-z][a-z0-9-]{1,40}$")

/** The gateway's rule for a person a default is set for, once lower-cased. */
internal fun isPersonEmail(value: String): Boolean = PERSON_EMAIL.matches(value.trim().lowercase())

/** The agent's name as the gateway saves it, with or without its `instance:` typed, or null when it would refuse it. */
internal fun hostAgentName(value: String): String? {
    val typed = value.trim().lowercase()
    return (if (typed.startsWith("instance:")) typed else "instance:$typed").takeIf(AGENT_NAME::matches)
}

/** The issuer as the gateway saves it, its origin, so another spelling of the same host is not a change. */
internal fun issuerOrigin(value: String): String {
    val typed = value.trim()
    val uri = runCatching { URI(typed) }.getOrNull() ?: return typed
    val scheme = uri.scheme?.lowercase() ?: return typed
    val host = uri.host?.lowercase()?.ifEmpty { null } ?: return typed
    val standard = if (scheme == "https") 443 else 80
    return "$scheme://$host" + if (uri.port == -1 || uri.port == standard) "" else ":${uri.port}"
}

internal val BINDING_REFUSALS = mapOf(
    "audience-not-served" to R.string.access_host_audience_not_served,
    "invalid-selection" to R.string.access_host_issuer_form,
    "not-found" to R.string.access_host_connection_gone,
)

internal val HOST_AGENT_REFUSALS = mapOf(
    "inactive-grant" to R.string.access_conn_level_gone,
    "host-not-bound" to R.string.access_host_not_bound,
    "invalid-selection" to R.string.access_host_invalid,
    "not-found" to R.string.access_host_entry_gone,
)

internal val AccessHostCheck.message: AccessWords
    get() = when {
        ok && keys == 1 -> accessWords(R.string.access_host_check_one_key)
        ok -> accessWords(R.string.access_host_check_keys, (keys ?: 0).toString())
        else -> accessWords(when (reason) {
            "invalid-issuer" -> R.string.access_host_issuer_form
            "not-found" -> R.string.access_host_check_no_keys_published
            "not-a-key-set" -> R.string.access_host_check_not_key_set
            "no-signing-keys" -> R.string.access_host_check_no_signing_keys
            else -> R.string.access_host_check_unreachable
        })
    }

internal val AccessConnectionHook.displayHost: String
    get() = host ?: runCatching { URI(url).host }.getOrNull() ?: url

/** Its state, its last delivery and its last error, one fact a line. */
internal fun AccessConnectionHook.facts(ago: (Long) -> String): List<AccessWords> = listOfNotNull(
    accessWords(R.string.access_hook_suspended_detail).takeIf { suspended == true },
    lastDeliveryAt?.let { accessWords(R.string.access_hook_last_delivery, ago(it)) } ?: accessWords(R.string.access_hook_nothing_delivered),
    lastError?.let { accessWords(R.string.access_hook_last_error, it) },
    accessWords(R.string.access_hook_previous_secret).takeIf { previousSecretSigning == true },
)

internal fun AccessConnectionHookTest.message(fallbackHost: String): AccessWords {
    val host = host ?: fallbackHost
    if (delivered) return accessWords(R.string.access_hook_test_accepted, host)
    val why: Any = status?.let { accessWords(R.string.access_hook_test_status, it.toString()) }
        ?: failure?.replace('_', ' ') ?: accessWords(R.string.access_hook_test_unreachable)
    return accessWords(R.string.access_hook_test_refused, host, why)
}
