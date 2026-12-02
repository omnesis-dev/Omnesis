// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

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
        assertEquals(PrivacyWatchDecision.OWNER_APPROVED, decision("approved", null, null))
        assertEquals(PrivacyWatchDecision.OWNER_DECLINED, decision("denied", null, owner))
        assertEquals(PrivacyWatchDecision.OWNER_DECLINED, decision("denied", null, null))
        assertEquals(PrivacyWatchDecision.WAITING, decision("pending", null, null))
        assertEquals(PrivacyWatchDecision.EXPIRED, decision("expired", review, null))
    }

    @Test
    fun eachDecisionReadsInWordsAndTone() {
        val expected = mapOf(
            PrivacyWatchDecision.POLICY_ALLOWED to PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "Allowed by your privacy policy"),
            PrivacyWatchDecision.POLICY_ASKED to PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Your privacy policy asks you"),
            PrivacyWatchDecision.POLICY_REFUSED to PrivacyOutcomeDisplay(PrivacyTone.KEPT, "Refused by your privacy policy"),
            PrivacyWatchDecision.OWNER_APPROVED to PrivacyOutcomeDisplay(PrivacyTone.RELEASED, "You approved"),
            PrivacyWatchDecision.OWNER_DECLINED to PrivacyOutcomeDisplay(PrivacyTone.KEPT, "You declined"),
            PrivacyWatchDecision.WAITING to PrivacyOutcomeDisplay(PrivacyTone.REVIEW, "Waiting for you"),
            PrivacyWatchDecision.EXPIRED to PrivacyOutcomeDisplay(PrivacyTone.WAITING, "Expired without a decision"),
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
    }

    @Test
    fun aCheckThatCouldNotRunShowsNoFindings() {
        assertEquals(1, reviewFindings(review()).size)
        assertEquals(emptyList<PrivacyFinding>(), reviewFindings(review().copy(fallbackCause = "request_failed")))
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
