// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Claude scheduled task an agent supplied as its watch's destination, as a watch request
 * carries it: read by its trigger id, and an unknown or malformed one read as none, as is a
 * request from a gateway that predates it. The instructions an agent saved with the watch read the
 * same tolerant way.
 */
class PrivacyWatchTaskDestinationTest {
    private fun approval(extra: String) = OmnesisJson.decodeFromString<PrivacySubscriptionApprovalEnvelope>(
        """{"approval":{"id":"approval-example","subscriptionId":"subscription-example",""" +
            """"workflowHandle":"workflow-example","integration":{"displayName":"Stellar Assistant","source":"token"},""" +
            """"status":"pending","interpretedCondition":{"summary":"A fictional invoice arrives","pushDetail":"existence"},""" +
            """"interpretation":{"summary":"A fictional invoice arrives","pushDetail":"existence"},""" +
            """"workflowId":"workflow-example","integrationDeviceId":null,"integrationDevice":null,""" +
            """"connection":{"grantId":"grant-example","name":"Stellar Assistant"},""" +
            """"workflow":{"id":"workflow-example","name":"Watch workflow","purpose":"Tell the connected app"},""" +
            """"revisionId":"revision-example","revision":1,"createdAt":100,"expiresAt":200,""" +
            """"condition":{"kind":"natural-language","description":"A fictional invoice arrives"},""" +
            """"reaction":{"kind":"agent-workflow","instruction":"Tell the connected app that it fired."},""" +
            """"categories":["documents"],"policyRevision":"policy-example"$extra}}""",
    ).approval

    @Test fun a_task_reads_by_its_trigger_id_and_the_connection_that_may_ask() {
        val detail = approval(
            ""","deliverTo":{"kind":"claude_task","watchId":"watch-example","triggerId":"trig_01Example",""" +
                """"awaitingOwner":true,"askGrantId":"grant-example","askConnectionName":"Stellar Assistant"}""",
        )
        assertEquals(
            PrivacyWatchTaskDestination(
                watchId = "watch-example",
                triggerId = "trig_01Example",
                awaitingOwner = true,
                askGrantId = "grant-example",
                askConnectionName = "Stellar Assistant",
            ),
            detail.deliverTo,
        )
        val copy = PrivacyWatchTaskCopy.of(detail.deliverTo!!)
        assertTrue(copy.explanation.contains("trig_01Example"))
        assertEquals("Asks Omnesis through Stellar Assistant.", copy.asker)
        assertNull(detail.deliverTo?.hookId)
    }

    @Test fun a_task_reads_the_hook_id_removing_it_names() {
        val detail = approval(
            ""","deliverTo":{"kind":"claude_task","watchId":"watch-example","triggerId":"trig_01Example",""" +
                """"hookId":"whook_example","awaitingOwner":true}""",
        )
        assertEquals("whook_example", detail.deliverTo?.hookId)
        val unreadable = approval(
            ""","deliverTo":{"kind":"claude_task","watchId":"watch-example","triggerId":"trig_01Example",""" +
                """"hookId":7,"awaitingOwner":true}""",
        )
        assertEquals("trig_01Example", unreadable.deliverTo?.triggerId)
        assertNull(unreadable.deliverTo?.hookId)
    }

    @Test fun an_unknown_or_malformed_destination_reads_as_none() {
        for (extra in listOf(
            "",
            ""","deliverTo":null""",
            ""","deliverTo":"claude_task"""",
            ""","deliverTo":{"kind":"carrier_pigeon","watchId":"watch-example"}""",
            ""","deliverTo":{"kind":"claude_task","watchId":"watch-example"}""",
            ""","deliverTo":{"kind":"claude_task","watchId":" ","triggerId":"trig_x","awaitingOwner":true}""",
            ""","deliverTo":{"kind":"claude_task","watchId":"w","triggerId":"trig_x","awaitingOwner":"yes"}""",
        )) {
            val detail = approval(extra)
            assertNull(extra, detail.deliverTo)
            assertEquals("grant-example", detail.connection?.grantId)
        }
    }

    @Test fun the_instructions_an_agent_saved_read_with_the_start_it_asks_for() {
        val detail = approval(
            ""","instructions":{"instructions":"File the fictional invoice under Bills.","prefer":"fresh_run"}""",
        )
        assertEquals(
            PrivacyWatchInstructions("File the fictional invoice under Bills.", PrivacyWatchPrefer.FRESH_RUN),
            detail.instructions,
        )
        assertEquals("When it fires: start a fresh run.", detail.instructions?.prefer?.text)
    }

    @Test fun instructions_that_say_nothing_read_as_none_and_an_unknown_start_keeps_the_text() {
        for (extra in listOf(
            "",
            ""","instructions":null""",
            ""","instructions":"File it"""",
            ""","instructions":{"instructions":" ","prefer":null}""",
            ""","instructions":{"prefer":"whenever"}""",
        )) {
            val detail = approval(extra)
            assertNull(extra, detail.instructions)
            assertEquals("grant-example", detail.connection?.grantId)
        }
        assertEquals(
            PrivacyWatchInstructions("File it.", null),
            approval(""","instructions":{"instructions":"File it.","prefer":"whenever"}""").instructions,
        )
    }

    @Test fun a_decision_carries_the_task_only_when_it_confirms_one() {
        assertEquals(
            """{"decision":"approve","confirmTask":{}}""",
            OmnesisJson.encodeToString(
                SubscriptionApprovalDecisionBody.serializer(),
                SubscriptionApprovalDecisionBody("approve", SubscriptionTaskConfirmation()),
            ),
        )
        assertEquals(
            """{"decision":"approve"}""",
            OmnesisJson.encodeToString(
                SubscriptionApprovalDecisionBody.serializer(),
                SubscriptionApprovalDecisionBody("approve"),
            ),
        )
    }
}
