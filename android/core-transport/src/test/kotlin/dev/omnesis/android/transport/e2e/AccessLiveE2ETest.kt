// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AccessConnectionsClient
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.AccessHostCheck
import dev.omnesis.android.transport.dto.AccessLevelTarget
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The agents connected to the gateway and what each may do, against a live gateway. */
class AccessLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var admin: AdminClient
    private lateinit var access: AccessConnectionsClient
    private val spare get() = live.fixture.spareConnectionId

    @Before
    fun setUp() {
        live = LiveGateway.open()
        admin = AdminClient(live.http)
        access = AccessConnectionsClient(live.http)
    }

    private suspend fun connection(id: String) = admin.accessOverview().principals.single { it.id == id }

    private suspend fun levelOf(id: String) = connection(id).grants.single { it.revokedAt == null }

    /**
     * The gateway gives an agent host three seconds to answer, which a busy test machine can
     * use up by itself. A host that did not answer is asked again, as its owner would.
     */
    private suspend fun checkedHost(issuer: String): AccessHostCheck {
        var checked = access.checkHost(issuer)
        repeat(4) {
            if (checked.reason != "unreachable") return checked
            delay(1_000)
            checked = access.checkHost(issuer)
        }
        return checked
    }

    @Test
    fun theOverviewSaysWhereAgentsConnect() = runBlocking<Unit> {
        val overview = admin.accessOverview()
        assertTrue(overview.principals.any { it.id == live.fixture.keeperConnectionId && it.name == "Fictional mail assistant" })
        assertTrue(overview.levels.any { it.connectionCount > 0 && it.rules.isNotEmpty() })
        val oauth = overview.oauth!!
        assertTrue(oauth.resource.endsWith("/mcp"))
        assertTrue(oauth.authorized.isNotEmpty())
        assertEquals("self-signed", oauth.certificate?.kind)
        assertEquals("listening", oauth.thisComputer?.state)
        assertTrue(access.gatewayCertificate().decodeToString().startsWith("-----BEGIN CERTIFICATE-----"))
        failure<GatewayException.NotFound> { access.tailscaleAddress() }
    }

    @Test
    fun aConnectionIsRenamedAndMovedBetweenLevels() = runBlocking<Unit> {
        val before = connection(spare).name
        access.rename(spare, "Fictional night assistant")
        assertEquals("Fictional night assistant", connection(spare).name)
        access.rename(spare, before)

        val grant = levelOf(spare)
        val level = admin.accessOverview().levels.single { it.id == grant.levelId }
        access.move(spare, AccessLevelTarget.New("Fictional reading level"), grant.revision)
        val moved = levelOf(spare)
        assertNotEquals(level.id, moved.levelId)
        assertEquals("Fictional reading level", admin.accessOverview().levels.single { it.id == moved.levelId }.name)
        val stale = failure<GatewayException.ServerError> {
            access.move(spare, AccessLevelTarget.Existing(level.id, level.revision), grant.revision + 1000)
        }
        assertEquals(409, stale.status)
        assertEquals("stale-revision", stale.body)
        val current = admin.accessOverview().levels.single { it.id == level.id }
        access.move(spare, AccessLevelTarget.Existing(level.id, current.revision), moved.revision)
        assertEquals(level.id, levelOf(spare).levelId)
        admin.deleteAccessLevel(moved.levelId!!)
        assertTrue(admin.accessOverview().levels.none { it.id == moved.levelId })
    }

    @Test
    fun aConnectionCallsForTheAgentsOfItsHost() = runBlocking<Unit> {
        val issuer = live.fixture.hostIssuer
        val checked = checkedHost(issuer)
        assertTrue(checked.toString(), checked.ok)
        assertEquals(1, checked.keys)
        val identity = access.hostIdentity()
        assertTrue(identity.bindings.isEmpty())
        access.bindHost(spare, issuer, identity.audiences.first())
        val level = admin.accessOverview().levels.first { it.connectionCount > 0 }
        val person = "maya.reeves@example.com"
        access.setHostAgent(spare, person, "instance:planner", level.id, noPasskey)
        access.setHostDefault(spare, person, level.id, noPasskey)
        val binding = access.hostIdentity().bindings.single()
        assertEquals(spare, binding.connectionId)
        assertEquals(issuer, binding.issuer)
        assertEquals("instance:planner", binding.agents.single().agent)
        assertEquals(level.name, binding.agents.single().levelName)
        assertEquals(person, binding.defaults.single().person)

        val agent = binding.agents.single().id
        val refused = failure<GatewayException.ServerError> { access.removeHostAgent(agent, acceptingDefault = false, noPasskey) }
        assertEquals("default-would-apply", refused.body)
        access.removeHostAgent(agent, acceptingDefault = true, noPasskey)
        access.clearHostDefault(spare, person)
        assertTrue(access.hostIdentity().bindings.single().run { agents.isEmpty() && defaults.isEmpty() })
        access.unbindHost(spare, noPasskey)
        assertTrue(access.hostIdentity().bindings.isEmpty())
    }

    @Test
    fun aConnectionReportsToAWebhook() = runBlocking<Unit> {
        val keeper = live.fixture.keeperConnectionId
        assertNull(access.hook(keeper))
        val url = "${live.fixture.receiverOrigin}/connection"
        val saved = access.setHook(keeper, url, noPasskey)
        assertTrue(saved.secret.orEmpty().isNotBlank())
        assertEquals(url, access.hook(keeper)?.url)
        assertNotEquals(saved.secret, access.rotateHook(keeper, noPasskey).secret)
        val tested = access.testHook(keeper)
        assertTrue(tested.toString(), tested.delivered)
        access.removeHook(keeper)
        assertNull(access.hook(keeper))
    }

    @Test
    fun aHomeNetworkAgentIsLetIn() = runBlocking<Unit> {
        val settings = GatewaySettingsClient(live.http)
        access.allowHomeNetworkAgents(noPasskey)
        try {
            assertEquals(true, admin.accessOverview().oauth?.homeNetwork?.allowed)
        } finally {
            settings.setMcpReach("home", "off", noPasskey)
        }
        assertEquals(false, admin.accessOverview().oauth?.homeNetwork?.allowed)
    }

    @Test
    fun anIntegrationIsPairedOntoALevel() = runBlocking<Unit> {
        val level = admin.accessOverview().levels.first()
        val pairing = admin.createPairing("integration", name = "Fictional workshop agent", accessLevelId = level.id, confirm = noPasskey)
        assertTrue(pairing.pairingCode.isNotBlank())
        assertTrue(pairing.expiresAt > System.currentTimeMillis())
        // Only an agent device has a level, and this phone is not one.
        failure<GatewayException> { access.setIntegrationLevel(live.deviceId, level, noPasskey) }
    }

    @Test
    fun aRemovedConnectionLosesItsAccess() = runBlocking<Unit> {
        val leaving = live.fixture.leavingConnectionId
        assertTrue(access.remove(leaving))
        assertTrue(admin.accessOverview().principals.none { it.id == leaving && it.revokedAt == null })
        assertFalse(access.remove(leaving))
    }
}
