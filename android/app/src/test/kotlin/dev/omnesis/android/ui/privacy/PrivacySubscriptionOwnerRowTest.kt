// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyInterpretedCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacySubscriptionCondition
import dev.omnesis.android.transport.dto.PrivacySubscriptionConnectionOwner
import dev.omnesis.android.transport.dto.PrivacySubscriptionIntegrationDevice
import dev.omnesis.android.transport.dto.PrivacySubscriptionReaction
import dev.omnesis.android.transport.dto.PrivacySubscriptionWorkflow
import dev.omnesis.android.transport.dto.PrivacyWatchTaskDestination
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The approval's owner row names the paired agent device, or the connected app that owns it, and
 * a request showing a waiting Claude task approves the task with the watch.
 */
class PrivacySubscriptionOwnerRowTest {

    @Test
    fun aDeviceOwnedApprovalNamesItsOwnerDevice() {
        val detail = approval().copy(
            integrationDeviceId = "integration-device-example",
            integrationDevice = PrivacySubscriptionIntegrationDevice(
                id = "integration-device-example",
                name = "Fictional OpenClaw integration",
                kind = "agent",
            ),
        )
        assertEquals("Owner device" to "Fictional OpenClaw integration", subscriptionApprovalOwnerRow(detail))
    }

    @Test
    fun aConnectionOwnedApprovalNamesTheConnectedApp() {
        val detail = approval().copy(
            connection = PrivacySubscriptionConnectionOwner(grantId = "grant-example", name = "Example MCP client"),
        )
        assertEquals("Connected app" to "Example MCP client", subscriptionApprovalOwnerRow(detail))
    }

    @Test
    fun approvingARequestShowingAWaitingTaskApprovesTheTaskToo() {
        val task = PrivacyWatchTaskDestination(
            watchId = "watch-example",
            triggerId = "trig_01Example",
            awaitingOwner = true,
            askGrantId = "grant-example",
        )
        assertTrue(approval().copy(deliverTo = task).approvesTask())
        assertFalse(approval().approvesTask())
        assertFalse(approval().copy(deliverTo = task.copy(awaitingOwner = false)).approvesTask())
        assertFalse(approval().copy(status = "approved", deliverTo = task).approvesTask())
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
