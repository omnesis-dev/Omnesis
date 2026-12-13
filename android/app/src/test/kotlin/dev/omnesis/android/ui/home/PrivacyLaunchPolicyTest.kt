// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the app does about privacy decisions when it comes forward, and what the menu says
 * about them — the two rules that decide whether an operator ever sees a held answer.
 */
class PrivacyLaunchPolicyTest {
    @Test fun the_badge_counts_separate_tasks_only_when_watches_are_available() {
        assertEquals(3, privacyDecisionsWaiting(1, 0, experimental = true, taskConfirmations = 2))
        assertEquals(1, privacyDecisionsWaiting(1, 0, experimental = false, taskConfirmations = 2))
    }

    @Test
    fun aHeldAnswerIsOpenedWhenTheAppComesForwardWithNothingElseAsked() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()

        assertTrue(presentation.present("approval-example", explicitLaunchPending = false))
    }

    @Test
    fun nothingIsOpenedWhenNoDecisionIsWaiting() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()

        assertFalse(presentation.present(null, explicitLaunchPending = false))
    }

    /** A launch still waiting on its bus names its own destination; the offer is dropped. */
    @Test
    fun aPendingExplicitLaunchWinsOverTheOffer() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()

        assertFalse(presentation.present("approval-example", explicitLaunchPending = true))
    }

    /**
     * A warm start delivers onStart() before onNewIntent(): the queue read is armed with no
     * launch in sight, the notification's approval then lands and is handled, and only
     * afterwards does the read reply. The reply must not stack a second decision on top.
     */
    @Test
    fun anExplicitLaunchHandledBeforeTheReplyArrivesStillWins() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        val readRevision = presentation.revision
        presentation.recordExplicitLaunch()

        assertFalse(presentation.present("approval-other", explicitLaunchPending = false, readRevision = readRevision))
        // Only reads begun before the explicit destination are fenced.
    }

    @Test
    fun aDroppedOfferKeepsThePresentationForTheNextForeground() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        val readRevision = presentation.revision
        presentation.recordExplicitLaunch()
        assertFalse(presentation.present("approval-example", explicitLaunchPending = false, readRevision = readRevision))

        presentation.beginForeground()
        assertTrue(presentation.present("approval-example", explicitLaunchPending = false))
    }

    @Test
    fun aPendingAnswerIsPresentedAgainOnTheNextForeground() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        assertTrue(presentation.present("approval-example", explicitLaunchPending = false))
        assertFalse(presentation.present("approval-example", explicitLaunchPending = false))
        presentation.beginForeground()
        assertTrue(presentation.present("approval-example", explicitLaunchPending = false))
    }

    @Test
    fun aDifferentAnswerCanArriveWhileTheAppStaysOpen() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        assertTrue(presentation.present("approval-first", explicitLaunchPending = false))
        assertTrue(presentation.present("approval-next", explicitLaunchPending = false))
    }

    @Test
    fun anExplicitLaunchDoesNotSuppressLaterNewRequests() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        presentation.recordExplicitLaunch()
        assertTrue(presentation.present("approval-next", explicitLaunchPending = false))
    }

    @Test
    fun alternatingQueueRowsDoNotReopenAnAlreadyPresentedRequest() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        assertTrue(presentation.present("approval-a", false))
        assertTrue(presentation.present("approval-b", false))
        assertFalse(presentation.present("approval-a", false))
    }

    @Test
    fun theNextUnseenRequestRemainsReachableWithoutWalkingAnotherPage() {
        val presentation = PendingApprovalPresentation()
        presentation.beginForeground()
        presentation.markPresented("approval-new")
        assertEquals("approval-older", presentation.nextUnpresented(listOf("approval-new", "approval-older")))
        presentation.markPresented("approval-older")
        assertEquals(null, presentation.nextUnpresented(listOf("approval-new", "approval-older")))
    }

    @Test
    fun theBadgeCountsHeldAnswersOnAStockGateway() {
        assertEquals(
            3,
            privacyDecisionsWaiting(heldAnswers = 3, watchRequests = 4, experimental = false),
        )
    }

    @Test
    fun theBadgeAddsWatchRequestsWhereTheyCanBeSettled() {
        assertEquals(
            7,
            privacyDecisionsWaiting(heldAnswers = 3, watchRequests = 4, experimental = true),
        )
    }

    @Test
    fun theBadgeAddsInstructionChangesBesideWatchRequests() {
        assertEquals(
            8,
            privacyDecisionsWaiting(heldAnswers = 3, watchRequests = 4, experimental = true, instructionChanges = 1),
        )
        assertEquals(
            3,
            privacyDecisionsWaiting(heldAnswers = 3, watchRequests = 4, experimental = false, instructionChanges = 1),
        )
    }

    @Test
    fun anUnreadableQueueCountsAsNoneRatherThanAWrongNumber() {
        assertEquals(
            2,
            privacyDecisionsWaiting(heldAnswers = 2, watchRequests = null, experimental = true),
        )
        assertEquals(
            0,
            privacyDecisionsWaiting(heldAnswers = null, watchRequests = null, experimental = true),
        )
    }
}
