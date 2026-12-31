// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.annotation.StringRes
import dev.omnesis.android.R

/**
 * The decisions the gateway's privacy and watch ledgers hold for the owner, counted by kind. The
 * watch kinds are counted only where the surface that decides them exists. [failed] when some
 * could not be read, so a count of none does not mean that nothing waits.
 */
data class PendingDecisions(
    val heldAnswers: Int = 0,
    val watchRequests: Int = 0,
    val instructionChanges: Int = 0,
    val taskConfirmations: Int = 0,
    val failed: Boolean = false,
) {
    val total: Int get() = heldAnswers + watchRequests + instructionChanges + taskConfirmations
}

/** A kind of decision that waits for the owner, the ones that expire soonest first. */
enum class WaitingApprovalKind(@StringRes val title: Int) {
    DEVICES(R.string.approvals_devices),
    ACCESS(R.string.approvals_access),
    ANSWERS(R.string.approvals_answers),
    WATCHES(R.string.approvals_watches),
    CHANGES(R.string.approvals_changes),
    TASKS(R.string.approvals_tasks),
}

/**
 * Everything that waits for the owner's decision: how many of each kind. [failed] when some
 * requests could not be read, so no entries does not mean that nothing waits.
 */
data class WaitingApprovals(
    val devices: Int = 0,
    val access: Int = 0,
    val decisions: PendingDecisions = PendingDecisions(),
    val failed: Boolean = decisions.failed,
) {
    data class Entry(val kind: WaitingApprovalKind, val count: Int)

    /** The kinds something waits of. */
    val entries: List<Entry>
        get() = WaitingApprovalKind.entries.map { Entry(it, count(it)) }.filter { it.count > 0 }

    val total: Int get() = devices + access + decisions.total

    /** The only kind that waits, which opens without the page that lists them. */
    val onlyKind: WaitingApprovalKind? get() = entries.singleOrNull()?.kind

    private fun count(kind: WaitingApprovalKind): Int = when (kind) {
        WaitingApprovalKind.DEVICES -> devices
        WaitingApprovalKind.ACCESS -> access
        WaitingApprovalKind.ANSWERS -> decisions.heldAnswers
        WaitingApprovalKind.WATCHES -> decisions.watchRequests
        WaitingApprovalKind.CHANGES -> decisions.instructionChanges
        WaitingApprovalKind.TASKS -> decisions.taskConfirmations
    }
}
