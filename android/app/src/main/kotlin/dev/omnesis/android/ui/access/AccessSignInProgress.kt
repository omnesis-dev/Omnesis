// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import dev.omnesis.android.transport.dto.AccessCredentialSummary
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AccessPrincipalSummary

/** How far an approved agent is with connecting. */
sealed interface AccessSignInProgress {
    data object Waiting : AccessSignInProgress
    data object SignedIn : AccessSignInProgress
    data class Reached(val at: Long) : AccessSignInProgress

    /** The gateway could not be read, so whether it signed in is not known. */
    data object Unconfirmed : AccessSignInProgress
}

/**
 * Follows the agent an approval let in from one read of the access overview to the next. [connectionId] is the
 * connection it took over, when it did; [known] are the sign-ins there were before, among which its own is not.
 */
data class AccessSignInFollower(
    val connectionId: String?,
    val known: Set<String>,
    val progress: AccessSignInProgress = AccessSignInProgress.Waiting,
    private val failures: Int = 0,
) {
    constructor(before: AccessOverview, connectionId: String?) :
        this(connectionId, before.principals.signIns().mapTo(hashSetOf()) { it.id })

    /** Nothing is left to wait for. */
    val settled: Boolean get() = progress is AccessSignInProgress.Reached

    /** [overview] is null when it could not be read. */
    fun receiving(overview: AccessOverview?): AccessSignInFollower {
        if (overview != null) return copy(progress = progressIn(overview), failures = 0)
        val lost = failures + 1 >= LOST_AFTER && progress == AccessSignInProgress.Waiting
        return copy(progress = if (lost) AccessSignInProgress.Unconfirmed else progress, failures = failures + 1)
    }

    private fun progressIn(overview: AccessOverview): AccessSignInProgress {
        val active = overview.principals.filter { connectionId == null || it.id == connectionId }.signIns()
            .filter { it.id !in known && it.revokedAt == null && it.status == "active" }
        if (active.isEmpty()) return AccessSignInProgress.Waiting
        return active.mapNotNull { it.lastUsedAt }.maxOrNull()?.let(AccessSignInProgress::Reached) ?: AccessSignInProgress.SignedIn
    }

    private companion object {
        /** Reads that fail one after another before the page stops implying that it will know. */
        const val LOST_AFTER = 2
    }
}

private fun List<AccessPrincipalSummary>.signIns(): List<AccessCredentialSummary> =
    flatMap { it.grants }.flatMap { it.credentials }
