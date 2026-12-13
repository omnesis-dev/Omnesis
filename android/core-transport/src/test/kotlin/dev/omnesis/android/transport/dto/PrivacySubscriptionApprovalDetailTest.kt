// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A watch request carries the privacy policy's review of it and who decided it. Both are absent
 * from a gateway that predates them, and a decider this build does not know reads as none.
 */
class PrivacySubscriptionApprovalDetailTest {
    private val review =
        """{"recipeVersion":"privacy-review-v1","provider":"example-provider","model":"example-reviewer",""" +
            """"confidence":0.9,"policyRevision":"policy-example","policyFamilyId":"policy-work-safe",""" +
            """"policyFamilyName":"Work safe","findings":[{"category":"documents","detailLevel":"existence",""" +
            """"subject":"user","disposition":"allow","description":"Only that an invoice arrived leaves."}],""" +
            """"rationale":"Only the existence of an invoice leaves Omnesis."}"""

    private fun approval(extra: String) = OmnesisJson.decodeFromString<PrivacySubscriptionApprovalEnvelope>(
        """{"approval":{"id":"approval-example","subscriptionId":"subscription-example",""" +
            """"workflowHandle":"workflow-example","integration":{"displayName":"Stellar Assistant","source":"token"},""" +
            """"status":"approved","interpretedCondition":{"summary":"A fictional invoice arrives","pushDetail":"existence"},""" +
            """"interpretation":{"summary":"A fictional invoice arrives","pushDetail":"existence"},""" +
            """"workflowId":"workflow-example","integrationDeviceId":null,"integrationDevice":null,""" +
            """"connection":{"grantId":"grant-example","name":"Stellar Assistant"},""" +
            """"workflow":{"id":"workflow-example","name":"Watch workflow","purpose":"Tell the connected app"},""" +
            """"revisionId":"revision-example","revision":1,"createdAt":100,"expiresAt":200,"resolvedAt":150,""" +
            """"condition":{"kind":"natural-language","description":"A fictional invoice arrives"},""" +
            """"reaction":{"kind":"agent-workflow","instruction":"Tell the connected app that it fired."},""" +
            """"categories":["documents"],"policyRevision":"policy-example"$extra}}""",
    ).approval

    @Test fun the_review_and_decider_decode() {
        val detail = approval(""","resolvedBy":"policy","privacyReview":$review""")
        assertEquals(PrivacySubscriptionResolver.POLICY, detail.resolvedBy)
        assertEquals(listOf("allow"), detail.privacyReview?.findings?.map { it.disposition })
        assertEquals("Work safe", detail.privacyReview?.policyFamilyName)
    }

    @Test fun every_decider_decodes() {
        for (resolver in PrivacySubscriptionResolver.entries) {
            assertEquals(resolver, approval(""","resolvedBy":"${resolver.wire}"""").resolvedBy)
        }
    }

    @Test fun an_older_gateway_decodes_with_neither() {
        val detail = approval("")
        assertNull(detail.privacyReview)
        assertNull(detail.resolvedBy)
        assertNull(detail.firingEstimate)
    }

    @Test fun replay_rate_and_private_samples_reach_owner_approval() {
        val detail = approval(""","firingEstimate":{"watchId":"watch-example","perDay":24,"basis":"firings","samples":[{"seq":7,"docId":"doc-example","title":"Fictional depot update"}],"requiresOwnerApproval":true}""")
        val estimate = requireNotNull(detail.firingEstimate)
        assertEquals(24.0, estimate.perDay)
        assertEquals("Fictional depot update", estimate.samples.single().title)
        assertTrue(estimate.explanation.contains("24.0 firings per day"))
        assertTrue(estimate.explanation.contains("Your confirmation is required"))
    }

    @Test fun incomplete_replay_does_not_read_as_zero_firings() {
        val detail = approval(""","firingEstimate":{"watchId":"watch-example","perDay":null,"basis":"nominations","samples":[],"unavailableRevisions":2,"shortWindowDays":0.2,"requiresOwnerApproval":true}""")
        val estimate = requireNotNull(detail.firingEstimate)
        assertNull(estimate.perDay)
        assertTrue(estimate.explanation.contains("could not be estimated"))
        assertTrue(estimate.explanation.contains("2 historical document revisions"))
        assertTrue(estimate.explanation.contains("too short"))
        assertFalse(estimate.explanation.contains("0.0"))
    }

    @Test fun a_list_row_carries_the_decider_and_whether_it_was_reviewed() {
        fun row(extra: String) = OmnesisJson.decodeFromString<PrivacySubscriptionApprovalsEnvelope>(
            """{"approvals":[{"id":"watch-approval","status":"pending"$extra}]}""",
        ).approvals.single()
        val legacy = row("")
        assertNull(legacy.resolvedBy)
        assertEquals(false, legacy.reviewed)
        val reviewed = row(""","reviewed":true,"resolvedBy":"policy"""")
        assertEquals(true, reviewed.reviewed)
        assertEquals(PrivacySubscriptionResolver.POLICY, reviewed.resolvedBy)
        assertEquals(PrivacySubscriptionResolver.HOOK, row(""","resolvedBy":"hook"""").resolvedBy)
        assertNull(row(""","resolvedBy":"a-future-decider"""").resolvedBy)
    }

    @Test fun nulls_and_an_unknown_decider_read_as_none() {
        val nulls = approval(""","privacyReview":null,"resolvedBy":null""")
        assertNull(nulls.privacyReview)
        assertNull(nulls.resolvedBy)
        assertNull(approval(""","resolvedBy":"a-future-decider"""").resolvedBy)
        assertNull(approval(""","resolvedBy":7""").resolvedBy)
    }
}
