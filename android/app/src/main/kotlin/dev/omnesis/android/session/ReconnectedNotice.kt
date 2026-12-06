// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import dev.omnesis.android.pairing.Pairing

/**
 * The confirmation a re-pair leaves behind: which gateway this phone is connected to now. Built
 * from the stored pairing alone, so it never waits on the gateway or on a model.
 */
data class ReconnectedNotice(val gatewayName: String?, val gatewayUrl: String) {
    val title: String
        get() = gatewayName?.takeIf { it.isNotBlank() }?.let { "Connected to $it" } ?: "Connected to your gateway"
}

/** Only a pairing that finished the re-pair flow confirms itself; a first pairing has setup for that. */
internal fun reconnectedNoticeAfterPairing(repairing: Boolean, pairing: Pairing): ReconnectedNotice? =
    if (repairing) ReconnectedNotice(pairing.gatewayName, pairing.url) else null

enum class ReconnectedNoticeDecision {
    /** Nothing to confirm. */
    NONE,

    /** The paired shell shows the confirmation. */
    SHOW,

    /** First-run phone setup presents instead and its own connected page confirms the pairing. */
    DISCARD,
}

fun reconnectedNoticeDecision(pending: Boolean, firstRunSetup: Boolean): ReconnectedNoticeDecision = when {
    !pending -> ReconnectedNoticeDecision.NONE
    firstRunSetup -> ReconnectedNoticeDecision.DISCARD
    else -> ReconnectedNoticeDecision.SHOW
}
