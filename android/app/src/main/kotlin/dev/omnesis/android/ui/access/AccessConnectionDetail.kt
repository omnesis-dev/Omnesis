// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*

/**
 * One connection as its own page shows it, and the rules behind managing it. The portal's connection menu and
 * iOS follow the same rules. [id] is the principal's, which every management route addresses the connection by.
 */
internal data class AccessConnectionDetail(
    val id: String,
    val name: String,
    val state: State,
    val grant: AccessGrantSummary,
    val level: AccessLevelSummary?,
    /** The sign-ins that have not been revoked, newest first. */
    val signIns: List<AccessCredentialSummary>,
) {
    /** [label] is what the page's tag says; an active connection has none. */
    enum class State(@StringRes val label: Int?) {
        ACTIVE(null),
        PENDING(R.string.access_conn_no_sign_in_yet),
        SIGNED_OUT(R.string.access_conn_signed_out),
        EXPIRED(R.string.access_conn_expired),
    }

    /** The app it signed in with, as it names itself on the newest sign-in that carries a name. */
    val clientName: String? get() = signIns.firstNotNullOfOrNull { it.clientName?.trim()?.ifEmpty { null } }
    val lastUsedAt: Long? get() = signIns.mapNotNull { it.lastUsedAt }.maxOrNull()

    /** Whether it can still be moved or bound. An expired connection is only renamed or removed. */
    val live: Boolean get() = state != State.EXPIRED

    /**
     * The level that goes unused once this connection is removed, which its removal offers to delete too.
     * [hostUses] counts the agents and defaults of hosts that get each level.
     */
    fun levelLeftUnused(hostUses: Map<String, Int>): AccessLevelSummary? = level?.takeIf {
        it.devices.isEmpty() && it.id !in hostUses && it.connectionCount - (if (live) 1 else 0) <= 0
    }

    companion object {
        fun of(id: String, overview: AccessOverview, nowMillis: Long): AccessConnectionDetail? {
            val principal = overview.principals.firstOrNull { it.id == id && it.revokedAt == null } ?: return null
            val grant = principal.grants.firstOrNull { it.revokedAt == null } ?: return null
            val signIns = grant.credentials.filter { it.revokedAt == null }.sortedByDescending { it.createdAt ?: 0 }
            val state = when {
                (grant.expiresAt ?: Long.MAX_VALUE) <= nowMillis -> State.EXPIRED
                signIns.any { it.status != "pending" } -> State.ACTIVE
                signIns.isEmpty() && grant.credentials.isNotEmpty() -> State.SIGNED_OUT
                else -> State.PENDING
            }
            return AccessConnectionDetail(principal.id, principal.name, state, grant, overview.levels.firstOrNull { it.id == grant.levelId }, signIns)
        }
    }
}

private fun accessConnectionsWhere(overview: AccessOverview, nowMillis: Long, holds: (AccessGrantSummary) -> Boolean): List<AccessConnectionDetail> =
    overview.principals
        .filter { principal -> principal.kind == "interactive" && principal.revokedAt == null && principal.grants.any { it.revokedAt == null && holds(it) } }
        .mapNotNull { AccessConnectionDetail.of(it.id, overview, nowMillis) }
        .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })

/** The connections on this level that have not been removed, expired ones included. */
internal fun AccessLevelSummary.connections(overview: AccessOverview, nowMillis: Long): List<AccessConnectionDetail> =
    accessConnectionsWhere(overview, nowMillis) { it.levelId == id }

/** The connections no listed level accounts for, so that no access is ever left off the Access page. */
internal fun unlistedConnections(overview: AccessOverview, nowMillis: Long): List<AccessConnectionDetail> {
    val known = overview.levels.map { it.id }.toSet()
    return accessConnectionsWhere(overview, nowMillis) { it.levelId !in known }
}

internal fun levelsByName(overview: AccessOverview): List<AccessLevelSummary> =
    overview.levels.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })

/** The levels an integration can be put on: those that answer questions, by name. */
internal fun levelsForIntegrations(overview: AccessOverview): List<AccessLevelSummary> =
    levelsByName(overview).filter { level -> level.rules.any { it.capability == AccessCapability.ANSWER } }

private fun levelNameTaken(name: String, overview: AccessOverview) =
    overview.levels.any { it.name.trim().equals(name.trim(), ignoreCase = true) }

/** Why a new level cannot be called [name], or null when it can. */
@StringRes
internal fun newLevelNameProblem(name: String, overview: AccessOverview): Int? = when {
    name.isBlank() -> R.string.access_conn_level_name_empty
    levelNameTaken(name, overview) -> R.string.access_conn_level_name_taken
    else -> null
}

/** The first name a new level can take: [base], then `base 2`, `base 3`…, cut so the number fits. */
internal fun freeLevelName(base: String, overview: AccessOverview): String {
    val root = utf16Prefix(base.trim(), MAX_ACCESS_NAME_LENGTH)
    var candidate = root
    var suffix = 2
    while (levelNameTaken(candidate, overview)) {
        val tail = " $suffix"
        candidate = utf16Prefix(root, MAX_ACCESS_NAME_LENGTH - tail.length) + tail
        suffix += 1
    }
    return candidate
}

internal val MOVE_REFUSALS = mapOf(
    "not-found" to R.string.access_conn_gone,
    "level-name-taken" to R.string.access_conn_level_name_taken,
    "inactive-grant" to R.string.access_conn_level_gone,
    "stale-revision" to R.string.access_conn_choices_changed,
)

internal val INTEGRATION_REFUSALS = mapOf(
    "invalid-selection" to R.string.access_integration_level_cannot_answer,
    "stale-revision" to R.string.access_integration_level_changed,
    "inactive-grant" to R.string.access_conn_level_gone,
    "device-not-integration" to R.string.access_integration_only,
)
