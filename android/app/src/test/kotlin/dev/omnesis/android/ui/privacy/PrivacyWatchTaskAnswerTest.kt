// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyInterpretedCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionReaction
import dev.omnesis.android.transport.dto.PrivacySubscriptionWorkflow
import dev.omnesis.android.transport.dto.PrivacyWatchTaskDestination
import dev.omnesis.android.transport.http.GatewayStepUpException
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Confirming or removing a Claude task that still waits on an approved watch: when the app offers
 * it, and how an answer and the re-read after it settle the screen. All fixture data is invented.
 */
class PrivacyWatchTaskAnswerTest {
    private val task = PrivacyWatchTaskDestination(
        watchId = "watch-northstar-updates",
        triggerId = "trig_01ExampleUpdates",
        awaitingOwner = true,
        askGrantId = "grant-northstar-example",
        askConnectionName = "Northstar desktop assistant",
    )
    private val approved = approval().copy(status = "approved", deliverTo = task)

    @Test
    fun theTaskHasItsOwnButtonsOnlyOnAnApprovedWatchWhereTheGatewayTakesTheAnswer() {
        assertTrue(approved.taskAwaitsOwnAnswer(capability = true))
        // An older gateway confirms it only in its portal: the card stays read-only.
        assertFalse(approved.taskAwaitsOwnAnswer(capability = false))
        // A pending request confirms the task with its approval: no second set of buttons.
        assertFalse(approved.copy(status = "pending").taskAwaitsOwnAnswer(capability = true))
        assertFalse(approved.copy(status = "denied").taskAwaitsOwnAnswer(capability = true))
        assertFalse(approved.copy(deliverTo = task.copy(awaitingOwner = false)).taskAwaitsOwnAnswer(capability = true))
        assertFalse(approved.copy(deliverTo = null).taskAwaitsOwnAnswer(capability = true))
    }

    @Test
    fun theScreenStateOffersTheButtonsWithTheirProgress() {
        val ui = PrivacySubscriptionApprovalUiState(
            loading = false,
            detail = approved,
            watchTaskConfirm = true,
            taskAnswering = WatchTaskAnswer.CONFIRM,
            watchPortalUrl = "https://gateway.example.com/portal/watches/watch-northstar-updates",
        )
        assertEquals(
            WatchTaskActionsUi(
                answering = WatchTaskAnswer.CONFIRM,
                portalUrl = "https://gateway.example.com/portal/watches/watch-northstar-updates",
            ),
            ui.taskActions,
        )
        assertNull(ui.copy(watchTaskConfirm = false).taskActions)
        assertNull(ui.copy(detail = approved.copy(status = "pending")).taskActions)
    }

    @Test
    fun anAnswerTheGatewayTookShowsTheReRead() = runTest {
        val latest = approved.copy(deliverTo = task.copy(awaitingOwner = false))
        val outcome = answerWatchTaskAndReconcile(answer = {}, reload = { latest })
        assertEquals(WatchTaskOutcome.Settled(latest, taken = true), outcome)
    }

    @Test
    fun anAnswerTheGatewayTookWithoutAReReadIsAppliedHere() = runTest {
        val outcome = answerWatchTaskAndReconcile(answer = {}, reload = { throw IOException("offline") })
        assertEquals(WatchTaskOutcome.Settled(null, taken = true), outcome)
        assertEquals(false, approved.afterTaskAnswer(WatchTaskAnswer.CONFIRM).deliverTo?.awaitingOwner)
        assertNull(approved.afterTaskAnswer(WatchTaskAnswer.REMOVE).deliverTo)
    }

    @Test
    fun aTaskThatNoLongerWaitsSettlesWithoutAnError() = runTest {
        val removedElsewhere = approved.copy(deliverTo = null)
        assertEquals(
            WatchTaskOutcome.Settled(removedElsewhere, taken = false),
            answerWatchTaskAndReconcile(answer = { throw GatewayException.NotFound() }, reload = { removedElsewhere }),
        )
        // A Remove that raced a confirmation leaves the confirmed task, even without a re-read.
        val raced = GatewayException.ServerError(409, "This task no longer waits for you.", "TASK_NOT_AWAITING")
        assertEquals(
            WatchTaskOutcome.Settled(null, taken = false),
            answerWatchTaskAndReconcile(answer = { throw raced }, reload = { throw IOException("offline") }),
        )
        // A lost response whose re-read shows the task confirmed is not offered again.
        val confirmed = approved.copy(deliverTo = task.copy(awaitingOwner = false))
        assertEquals(
            WatchTaskOutcome.Settled(confirmed, taken = false),
            answerWatchTaskAndReconcile(answer = { throw IOException("reset") }, reload = { confirmed }),
        )
    }

    @Test
    fun aRefusalWhileTheTaskStillWaitsIsAFailure() = runTest {
        val error = GatewayStepUpException(GatewayStepUpException.Reason.NOT_CONFIRMED)
        val outcome = answerWatchTaskAndReconcile(answer = { throw error }, reload = { approved })
        outcome as WatchTaskOutcome.Failed
        assertSame(error, outcome.error)
        assertEquals(approved, outcome.latest)
        val offline = answerWatchTaskAndReconcile(
            answer = { throw IOException("offline") },
            reload = { throw IOException("offline") },
        )
        assertNull((offline as WatchTaskOutcome.Failed).latest)
    }

    @Test
    fun aFailedAnswerSaysWhyInline() {
        assertNull(watchTaskFailure(GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED)))
        assertEquals(
            WatchTaskFailure.StepUp("Your passkey didn't confirm this change. Try again."),
            watchTaskFailure(GatewayStepUpException(GatewayStepUpException.Reason.NOT_CONFIRMED)),
        )
        assertTrue(watchTaskFailure(GatewayException.Forbidden("locked", "STEP_UP_UNAVAILABLE")) is WatchTaskFailure.StepUp)
        assertEquals(WatchTaskFailure.PortalOnly, watchTaskFailure(GatewayException.Forbidden("portal session required")))
        assertEquals(WatchTaskFailure.Generic, watchTaskFailure(GatewayException.ServerError(500, "boom")))
    }

    private fun approval() = PrivacySubscriptionApprovalDetail(
        id = "subscription-approval-example",
        subscriptionId = "subscription-example",
        workflowHandle = "workflow-example",
        integration = PrivacyExternalAgentIdentity(displayName = "Example MCP client", source = "token"),
        status = "pending",
        interpretedCondition = PrivacyInterpretedCondition(summary = "A fictional update requests a decision."),
        interpretation = PrivacyInterpretedCondition(summary = "A fictional update requests a decision."),
        workflowId = "workflow-example",
        workflow = PrivacySubscriptionWorkflow(
            id = "workflow-example",
            name = "Fictional project review",
            purpose = "Review invented project updates.",
        ),
        revisionId = "revision-example",
        revision = 1,
        createdAt = 100,
        expiresAt = 200,
        condition = PrivacySubscriptionCondition(description = "a fictional project update requests a decision"),
        reaction = PrivacySubscriptionReaction(instruction = "Prepare an invented checklist."),
        categories = listOf("documents"),
        policyRevision = "policy-example",
    )
}
