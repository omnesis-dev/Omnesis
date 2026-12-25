// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import dev.omnesis.android.transport.dto.*

/** Invented agents, their gateway's addresses and an agent host, as the agent pages' tests and renders share them. */
internal object AgentAccessFixtures {
    const val NOW = 1_772_446_500_000L
    const val OWN = "https://omnesis.example.com/mcp"
    const val RELAY = "https://g-fictional.relay.example.test/mcp"
    const val HOME = "https://192.0.2.20:7600/mcp"

    private val everything = AccessSourceBoundary(AccessSourceMode.ALL, emptyList())
    val research = AccessLevelSummary("level-research", "Research assistant", 4, listOf(
        AccessGrantRule.answer(everything, AccessAnswerRelease.reviewed("policy-everyday")), AccessGrantRule.direct(everything),
    ), 1, listOf(AccessLevelDevice("device-speaker", "Kitchen speaker", "integration")))
    val notes = AccessLevelSummary("level-notes", "Notes capture", 1, listOf(AccessGrantRule.notes()), 0)

    private fun connection(id: String, name: String, app: String, level: AccessLevelSummary, expiresAt: Long? = null) = AccessPrincipalSummary(
        id, name, "interactive", listOf(AccessGrantSummary("grant-$id", name, 7, level.rules, listOf(
            AccessCredentialSummary("sign-in-$id", name, "active", lastUsedAt = NOW - 7_200_000, clientName = app, createdAt = 1_771_424_400_000L),
        ), expiresAt = expiresAt, levelId = level.id)),
    )

    /** Aurora Planner answers questions; Riverside Notes only takes notes, and has expired. */
    val overview = AccessOverview(
        principals = listOf(connection("aurora", "Aurora Planner", "ChatGPT", research), connection("riverside", "Riverside Notes", "Codex", notes, expiresAt = NOW - 1)),
        sources = emptyList(), policyFamilies = listOf(AccessPolicyFamilySummary("policy-everyday", "Everyday privacy", "4")),
        levels = listOf(research, notes),
    )

    fun addresses(homeAllowed: Boolean = true) = AccessOAuthAddresses(
        OWN, loopbackOnly = false,
        resources = listOf(
            AccessOAuthAddresses.Resource(OWN, servedByGateway = false, direct = false, publiclyTrusted = true),
            AccessOAuthAddresses.Resource(RELAY, servedByGateway = true, direct = false, publiclyTrusted = true),
        ),
        tlsFingerprintSha256 = "4F:1A:2B:3C", certificate = AccessOAuthAddresses.Certificate("mkcert", "/home/maya/omnesis/rootCA.pem"),
        thisComputer = AccessOAuthAddresses.ThisComputer("listening", "http://localhost:7601/mcp", 7601, "https://localhost:7600"),
        homeNetwork = AccessOAuthAddresses.HomeNetwork(homeAllowed, listOf(AccessOAuthAddresses.Resource(HOME, servedByGateway = true, direct = true, publiclyTrusted = false))),
    )

    val relayReady = CloudRelayStatus(enabled = true, serviceConfigured = true, publicMcp = CloudRelayPublicMcp(ready = true, url = RELAY))

    /** Aurora Planner's host: two people, one agent refused, and one level beyond the connection's own. */
    fun hosts(expired: Boolean = false) = AccessHostIdentity(
        listOf(AccessHostBinding(
            "aurora", "https://agents.example.com", OWN, if (expired) "expired" else "active",
            agents = listOf(
                AccessHostBinding.Agent("agent-1", "maya@example.com", "instance:researcher-1", notes.id, beyondConnection = true),
                AccessHostBinding.Agent("agent-2", "maya@example.com", "instance:mail-sorter"),
                AccessHostBinding.Agent("agent-3", "jamie@example.com", "instance:planner", research.id),
            ),
            defaults = listOf(AccessHostBinding.Default("maya@example.com", research.id)),
        )),
        audiences = listOf(OWN, HOME),
    )

    val hook = AccessConnectionHook("https://agents.example.com/omnesis", "agents.example.com", lastDeliveryAt = NOW - 7_200_000, previousSecretSigning = true)
}
