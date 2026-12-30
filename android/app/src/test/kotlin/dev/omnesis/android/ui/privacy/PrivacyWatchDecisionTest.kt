// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyFinding
import dev.omnesis.android.transport.dto.PrivacyInterpretedCondition
import dev.omnesis.android.transport.dto.PrivacyReviewRecord
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalSummary
import dev.omnesis.android.transport.dto.PrivacySubscriptionCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionConnectionOwner
import dev.omnesis.android.transport.dto.PrivacySubscriptionReaction
import dev.omnesis.android.transport.dto.PrivacySubscriptionResolver
import dev.omnesis.android.transport.dto.PrivacySubscriptionWorkflow
import org.junit.Assert.assertEquals
import org.junit.Test

/** What became of a watch request, read from its status, its decider and its privacy check. */
class PrivacyWatchDecisionTest {

    @Test
    fun theDecisionFollowsStatusDeciderAndReview() {
        val review = review()
        val policy = PrivacySubscriptionResolver.POLICY
        val owner = PrivacySubscriptionResolver.OWNER
        assertEquals(PrivacyWatchDecision.POLICY_ALLOWED, decision("approved", review, policy))
        assertEquals(PrivacyWatchDecision.POLICY_ASKED, decision("pending", review, null))
        assertEquals(PrivacyWatchDecision.POLICY_REFUSED, decision("denied", review, policy))
        assertEquals(PrivacyWatchDecision.OWNER_APPROVED, decision("approved", review, owner))
        assertEquals(PrivacyWatchDecision.OWNER_APPROVED, decision("approved", null, PrivacySubscriptionResolver.OPERATOR))
        assertEquals(PrivacyWatchDecision.APPROVED, decision("approved", review, null))
        assertEquals(PrivacyWatchDecision.OWNER_DECLINED, decision("denied", null, owner))
        assertEquals(PrivacyWatchDecision.OWNER_DECLINED, decision("denied", null, PrivacySubscriptionResolver.OPERATOR))
        assertEquals(PrivacyWatchDecision.NOT_ALLOWED, decision("denied", review, null))
        assertEquals(PrivacyWatchDecision.WAITING, decision("pending", null, null))
        assertEquals(PrivacyWatchDecision.EXPIRED, decision("expired", review, null))
    }

    @Test
    fun onlyPendingWaitsAndAnUnknownStatusSaysSo() {
        for (status in listOf("a-future-status", "", "active")) {
            assertEquals(status, PrivacyWatchDecision.UNKNOWN, decision(status, review(), null))
        }
        assertEquals(
            "This gateway reported a status this app can't read.",
            privacyWatchDecisionNote(PrivacyWatchDecision.UNKNOWN),
        )
        PrivacyWatchDecision.entries.filter { it != PrivacyWatchDecision.UNKNOWN }.forEach {
            assertEquals(null, privacyWatchDecisionNote(it))
        }
    }

    @Test
    fun aLaterRevisionAsksToChangeAWatch() {
        val agent = approval().integration
        assertEquals("Stellar Assistant asked for a watch", privacyWatchRequestTitle(agent, 1))
        assertEquals("Stellar Assistant asked to change a watch", privacyWatchRequestTitle(agent, 2))
    }

    @Test
    fun eachDecisionReadsInWordsAndTone() {
        val expected = mapOf(
            PrivacyWatchDecision.POLICY_ALLOWED to PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Allowed by your privacy policy"),
            PrivacyWatchDecision.POLICY_ASKED to PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Your privacy policy asks you"),
            PrivacyWatchDecision.POLICY_REFUSED to PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Refused by your privacy policy"),
            PrivacyWatchDecision.OWNER_APPROVED to PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "You approved"),
            PrivacyWatchDecision.OWNER_DECLINED to PrivacyOutcomeDisplay(PrivacyTone.KEPT, "You declined"),
            PrivacyWatchDecision.HOOK_APPROVED to PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Approved by the approval service"),
            PrivacyWatchDecision.HOOK_DECLINED to PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Denied by the approval service"),
            PrivacyWatchDecision.APPROVED to PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Approved"),
            PrivacyWatchDecision.NOT_ALLOWED to PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Not allowed"),
            PrivacyWatchDecision.WAITING to PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Waiting for you"),
            PrivacyWatchDecision.EXPIRED to PrivacyOutcomeDisplay(PrivacyTone.WAITING, "Expired without a decision"),
            PrivacyWatchDecision.UNKNOWN to PrivacyOutcomeDisplay(PrivacyTone.WAITING, "Status not recognised"),
        )
        assertEquals(PrivacyWatchDecision.entries.toSet(), expected.keys)
        expected.forEach { (decision, display) -> assertEquals(display, privacyWatchDecisionDisplay(decision)) }
    }

    @Test
    fun aListRowReadsTheSameWay() {
        val row = PrivacySubscriptionApprovalSummary(status = "pending")
        assertEquals(PrivacyWatchDecision.WAITING, privacyWatchDecision(row))
        assertEquals(PrivacyWatchDecision.POLICY_ASKED, privacyWatchDecision(row.copy(reviewed = true)))
        assertEquals(
            PrivacyWatchDecision.POLICY_REFUSED,
            privacyWatchDecision(row.copy(status = "denied", resolvedBy = PrivacySubscriptionResolver.POLICY, reviewed = true)),
        )
        assertEquals(PrivacyWatchDecision.APPROVED, privacyWatchDecision(row.copy(status = "approved")))
        assertEquals(PrivacyWatchDecision.UNKNOWN, privacyWatchDecision(row.copy(status = "a-future-status")))
    }

    @Test
    fun aCheckThatCouldNotRunShowsNoFindings() {
        assertEquals(1, reviewFindings(review()).size)
        assertEquals(emptyList<PrivacyFinding>(), reviewFindings(review().copy(fallbackCause = "request_failed")))
    }

    @Test
    fun aCheckThatConcludedNothingLeavesItWaitingForTheOwner() {
        val failed = review().copy(fallbackCause = "request_failed")
        val unsure = review().copy(fallbackCause = "low_confidence")
        assertEquals(PrivacyWatchDecision.POLICY_ASKED, decision("pending", review(), null))
        assertEquals(PrivacyWatchDecision.WAITING, decision("pending", failed, null))
        assertEquals(PrivacyWatchDecision.WAITING, decision("pending", unsure, null))
        assertEquals(R.string.privacy_watch_check_incomplete, watchCheckInconclusive(failed))
        assertEquals(R.string.privacy_watch_check_unsure, watchCheckInconclusive(unsure))
        assertEquals(null, watchCheckInconclusive(review()))
    }

    /**
     * A request opened after it was decided — from a notification, after another device or the
     * policy decided it — says what was decided; one still waiting, or with no known decider, adds
     * nothing to the outcome chip.
     */
    @Test
    fun aDecidedRequestSaysWhatWasDecided() {
        val owner = PrivacySubscriptionResolver.OWNER
        val policy = PrivacySubscriptionResolver.POLICY
        fun line(status: String, by: PrivacySubscriptionResolver?) =
            watchRequestDecidedLine(approval().copy(status = status, resolvedBy = by))
        assertEquals(R.string.watch_request_you_approved, line("approved", owner))
        assertEquals(R.string.watch_request_you_denied, line("denied", PrivacySubscriptionResolver.OPERATOR))
        assertEquals(R.string.watch_request_policy_approved, line("approved", policy))
        assertEquals(R.string.watch_request_policy_denied, line("denied", policy))
        assertEquals(R.string.watch_request_hook_approved, line("approved", PrivacySubscriptionResolver.HOOK))
        assertEquals(R.string.watch_request_hook_denied, line("denied", PrivacySubscriptionResolver.HOOK))
        assertEquals(R.string.watch_request_expired, line("expired", null))
        assertEquals(null, line("pending", null))
        assertEquals(null, line("approved", null))
        assertEquals(null, line("a-future-status", owner))
    }

    private fun decision(status: String, review: PrivacyReviewRecord?, resolvedBy: PrivacySubscriptionResolver?) =
        privacyWatchDecision(approval().copy(status = status, privacyReview = review, resolvedBy = resolvedBy))

    private fun review() = PrivacyReviewRecord(
        recipeVersion = "privacy-review-v1",
        policyRevision = "policy-example",
        findings = listOf(
            PrivacyFinding(
                category = "documents",
                detailLevel = "existence",
                subject = "user",
                disposition = "allow",
                description = "Only that an invoice arrived leaves.",
            ),
        ),
        rationale = "Only the existence of an invoice leaves Omnesis.",
        policyFamilyId = "policy-work-safe",
        policyFamilyName = "Work safe",
    )

    private fun approval() = PrivacySubscriptionApprovalDetail(
        id = "subscription-approval-example",
        subscriptionId = "subscription-example",
        workflowHandle = "workflow-example",
        integration = PrivacyExternalAgentIdentity(displayName = "Stellar Assistant", source = "token"),
        status = "pending",
        interpretedCondition = PrivacyInterpretedCondition(summary = "A fictional invoice arrives."),
        interpretation = PrivacyInterpretedCondition(summary = "A fictional invoice arrives."),
        workflowId = "workflow-example",
        connection = PrivacySubscriptionConnectionOwner(grantId = "grant-example", name = "Stellar Assistant"),
        workflow = PrivacySubscriptionWorkflow(
            id = "workflow-example",
            name = "Invoice reminders",
            purpose = "Remind the owner about invented invoices.",
        ),
        revisionId = "revision-example",
        revision = 1,
        createdAt = 100,
        expiresAt = 200,
        condition = PrivacySubscriptionCondition(description = "an invented invoice arrives"),
        reaction = PrivacySubscriptionReaction(instruction = "Tell the owner in one sentence."),
        categories = listOf("documents"),
        policyRevision = "policy-example",
    )
}
