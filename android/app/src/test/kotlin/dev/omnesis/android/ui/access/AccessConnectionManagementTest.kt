// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.transport.http.GatewayStepUpException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What one connection's page and its agent host show and offer. Mirrors the iOS `AccessConnectionManagementTests`. */
class AccessConnectionManagementTest {
    private fun overview(
        connections: Int = 1, devices: List<AccessLevelDevice> = emptyList(), credentials: List<AccessCredentialSummary> = emptyList(),
        expiresAt: Long? = null, levelId: String? = "level-1",
    ) = AccessOverview(
        listOf(AccessPrincipalSummary("p1", "Desk", "interactive", listOf(AccessGrantSummary("g1", "Desk", 1, listOf(AccessGrantRule.notes()), credentials, expiresAt, levelId = levelId)))),
        emptyList(), levels = listOf(AccessLevelSummary("level-1", "Notes", 1, listOf(AccessGrantRule.notes()), connections, devices)),
    )

    private fun signIn(status: String, revoked: Boolean = false) = AccessCredentialSummary(status, "Desk", status, revokedAt = if (revoked) 1 else null)
    private fun detail(overview: AccessOverview) = AccessConnectionDetail.of("p1", overview, nowMillis = 100)

    @Test fun a_connections_state_comes_from_its_sign_ins() {
        assertEquals(AccessConnectionDetail.State.PENDING, detail(overview())?.state)
        assertEquals(AccessConnectionDetail.State.PENDING, detail(overview(credentials = listOf(signIn("pending"))))?.state)
        assertEquals(AccessConnectionDetail.State.ACTIVE, detail(overview(credentials = listOf(signIn("active"))))?.state)
        assertEquals(AccessConnectionDetail.State.SIGNED_OUT, detail(overview(credentials = listOf(signIn("active", revoked = true))))?.state)
        val expired = detail(overview(credentials = listOf(signIn("active")), expiresAt = 100))
        assertEquals(AccessConnectionDetail.State.EXPIRED, expired?.state)
        assertEquals(false, expired?.live)
    }

    @Test fun removal_offers_the_level_nothing_else_uses() {
        assertEquals("level-1", detail(overview())?.levelLeftUnused(emptyMap())?.id)
        assertNull(detail(overview(connections = 2))?.levelLeftUnused(emptyMap()))
        assertNull(detail(overview(devices = listOf(AccessLevelDevice("d", "Speaker", "integration"))))?.levelLeftUnused(emptyMap()))
        assertNull(detail(overview())?.levelLeftUnused(mapOf("level-1" to 1)))
    }

    @Test fun a_connection_on_no_listed_level_is_still_listed() {
        assertTrue(unlistedConnections(overview(), 100).isEmpty())
        assertEquals(listOf("p1"), unlistedConnections(overview(levelId = null), 100).map { it.id })
        assertEquals(listOf("p1"), unlistedConnections(overview(levelId = "gone"), 100).map { it.id })
    }

    @Test fun a_new_level_takes_the_first_free_name() {
        assertEquals("Desk", freeLevelName("Desk", overview()))
        assertEquals("Notes 2", freeLevelName("Notes", overview()))
        assertEquals(R.string.access_conn_level_name_taken, newLevelNameProblem(" notes ", overview()))
        assertEquals(R.string.access_conn_level_name_empty, newLevelNameProblem(" ", overview()))
    }

    @Test fun a_binding_groups_its_agents_by_person() {
        val binding = AccessHostBinding(
            "p1", "https://agents.example.com", AgentAccessFixtures.OWN,
            agents = listOf(
                AccessHostBinding.Agent("1", "maya@example.com", "instance:planner", "level-1"),
                AccessHostBinding.Agent("2", "Studio", "instance:planner"),
            ),
            defaults = listOf(AccessHostBinding.Default("jamie@example.com", "level-1")),
        )
        assertEquals(listOf("jamie@example.com", "maya@example.com", "Studio"), binding.people.map { it.person })
        assertEquals(listOf(true, true, false), binding.people.map { it.offersDefault })
        assertEquals(mapOf("level-1" to 2), AccessHostIdentity(listOf(binding)).levelUses)
    }

    @Test fun an_expired_binding_offers_only_the_level_it_has() {
        val binding = AccessHostBinding("p1", "", "", state = "expired")
        assertEquals(listOf("level-1"), binding.offeredLevels(overview().levels, "level-1").map { it.id })
        assertTrue(binding.offeredLevels(overview().levels, null).isEmpty())
    }

    @Test fun an_agent_is_named_the_way_the_gateway_saves_it() {
        assertEquals("instance:researcher-1", hostAgentName(" Researcher-1 "))
        assertEquals("instance:planner", hostAgentName("instance:planner"))
        assertNull(hostAgentName("1st"))
        assertNull(hostAgentName(""))
    }

    @Test fun another_spelling_of_the_same_host_is_no_change() {
        assertEquals("https://agents.example.com", issuerOrigin("https://Agents.example.com:443/"))
        assertEquals("http://localhost:9000", issuerOrigin("http://localhost:9000"))
    }

    @Test fun only_a_level_with_answer_is_offered_to_an_integration() {
        assertEquals(listOf("level-research"), levelsForIntegrations(AgentAccessFixtures.overview).map { it.id })
        val lost = IntegrationLevelState(IntegrationLevelTarget("device-speaker", "Kitchen speaker", "level-notes"), AgentAccessFixtures.overview)
        assertTrue(lost.levelLost)
        assertFalse(lost.canSave)
        val revoked = IntegrationLevelState(IntegrationLevelTarget("device-speaker", "Kitchen speaker", "level-research", onlyRemoves = true), AgentAccessFixtures.overview, selected = null)
        assertTrue(revoked.canSave)
    }

    @Test fun a_refusal_is_worded_and_an_unknown_one_is_not() {
        fun failure(status: Int, body: String) = accessActionFailure(GatewayException.ServerError(status, body), R.string.access_conn_move_failed, MOVE_REFUSALS)
        assertEquals(accessWords(R.string.access_conn_choices_changed), failure(409, """{"error":"stale-revision"}"""))
        assertEquals(accessWords(R.string.access_conn_move_failed), failure(400, """{"error":"some-later-name"}"""))
        assertEquals(accessWords(R.string.access_refused_by_older_gateway), accessActionFailure(GatewayException.Forbidden(), R.string.access_conn_move_failed))
        assertNull(accessActionFailure(GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED), R.string.access_conn_move_failed))
    }

    @Test fun a_test_firing_says_why_it_was_not_accepted() {
        assertEquals(accessWords(R.string.access_hook_test_accepted, "agents.example.com"), AccessConnectionHookTest(true).message("agents.example.com"))
        assertEquals(
            accessWords(R.string.access_hook_test_refused, "agents.example.com", accessWords(R.string.access_hook_test_status, "503")),
            AccessConnectionHookTest(false, status = 503).message("agents.example.com"),
        )
    }
}
