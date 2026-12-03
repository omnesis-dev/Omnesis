// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

/** Each pending request is presented once per foreground; a later explicit launch fences old reads. */
internal class PendingApprovalPresentation {
    var revision: Long = 0L
        private set
    private val presented = mutableSetOf<String>()

    fun beginForeground() {
        revision++
        presented.clear()
    }

    fun nextUnpresented(ids: List<String>): String? = ids.firstOrNull { it !in presented }

    fun markPresented(approvalId: String) { presented.add(approvalId) }

    fun recordExplicitLaunch() { revision++ }

    fun present(approvalId: String?, explicitLaunchPending: Boolean, readRevision: Long = revision): Boolean {
        if (approvalId == null || explicitLaunchPending || readRevision != revision) return false
        return presented.add(approvalId)
    }
}
