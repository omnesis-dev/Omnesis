// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What waits for the owner, counted once per kind for the menu row and for its page. */
class WaitingApprovalsTest {
    @Test fun `every kind is counted, the ones that expire soonest first`() {
        val waiting = WaitingApprovals(devices = 1, access = 2, decisions = PendingDecisions(3, 4, 5, 6))
        assertEquals(21, waiting.total)
        assertEquals(WaitingApprovalKind.entries.zip(1..6), waiting.entries.map { it.kind to it.count })
        assertNull("several kinds open the page that lists them", waiting.onlyKind)
    }

    @Test fun `one kind alone is named however many of it wait`() {
        val waiting = WaitingApprovals(decisions = PendingDecisions(taskConfirmations = 3))
        assertEquals(WaitingApprovalKind.TASKS, waiting.onlyKind)
        assertEquals(3, waiting.total)
    }

    @Test fun `decisions that could not be read make the whole incomplete`() {
        assertTrue(WaitingApprovals(devices = 1, decisions = PendingDecisions(failed = true)).failed)
        assertFalse(WaitingApprovals(devices = 1).failed)
    }

    @Test fun `nothing waiting has no rows`() {
        assertEquals(emptyList<WaitingApprovals.Entry>(), WaitingApprovals().entries)
        assertEquals(0, WaitingApprovals().total)
        assertNull(WaitingApprovals().onlyKind)
    }
}
