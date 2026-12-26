// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import dev.omnesis.android.R
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.dto.AccessHostIdentity
import dev.omnesis.android.transport.dto.AccessLevelTarget
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.ui.common.OpenViewModels
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The agent pages over a scripted gateway: what a change sends, and what the page says when it is refused. */
@OptIn(ExperimentalCoroutinesApi::class)
class AgentAccessViewModelTest {
    private val fixtures = AgentAccessFixtures
    private lateinit var server: MockWebServer
    private val models = OpenViewModels()

    // A reload can still be recording requests while an assertion iterates after the page closes.
    private val sent = CopyOnWriteArrayList<String>()

    /** What each route answers, by its method and path. A route that is missing answers 404, as an older gateway would. */
    private val routes = Collections.synchronizedMap(mutableMapOf<String, MockResponse>())

    @Before fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
        server = MockWebServer().apply {
            dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val route = "${request.method} ${request.path}"
                    sent += route
                    return routes[route] ?: MockResponse().setResponseCode(404).setBody("""{"error":"not found"}""")
                }
            }
            start()
        }
        answer("GET /admin/access", OmnesisJson.encodeToString(fixtures.overview.copy(oauth = fixtures.addresses(homeAllowed = false))))
        answer("GET /admin/access/host-identity", OmnesisJson.encodeToString(fixtures.hosts()))
        answer("GET /admin/access/connections/aurora/hook", """{"hook":null}""")
    }

    @After fun tearDown() {
        models.close(server::shutdown)
        Dispatchers.resetMain()
    }

    private fun answer(route: String, body: String = "{}", status: Int = 200) {
        routes[route] = MockResponse().setResponseCode(status).setBody(body)
    }

    private fun gateway(): () -> AccessOwnerSession? {
        val owner = AccessOwnerSession(AdminClient(GatewayHttp(OkHttpClient(), server.url("/"), "admin-token")), confirm = null, ownerActions = true, watches = true)
        return { owner }
    }

    private fun <T> Flow<T>.await(what: (T) -> Boolean): T = runBlocking { withTimeout(10_000) { first(what) } }

    private fun connection(hosts: AccessHostIdentity? = fixtures.hosts()): AccessConnectionViewModel =
        models.open(AccessConnectionViewModel(gateway())).also { it.open("aurora", fixtures.overview, hosts) }

    private fun AccessConnectionViewModel.settled() = state.await { it?.busy == false }!!

    @Test fun a_refused_move_stays_on_its_page_and_says_why() {
        answer("PUT /admin/access/connections/aurora/level", """{"error":"stale-revision"}""", 409)
        val vm = connection()
        vm.show(AccessConnectionState.Page.MOVE)
        vm.move(AccessLevelTarget.Existing("level-notes", 1))
        val state = vm.settled()
        assertEquals(AccessConnectionState.Page.MOVE, state.page)
        assertEquals(accessWords(R.string.access_conn_choices_changed), state.problem)
    }

    @Test fun a_level_still_in_use_is_kept_and_the_page_says_so() {
        answer("POST /portal/api/access/revoke", """{"revoked":true}""")
        answer("DELETE /admin/access/levels/level-research", """{"error":"level-in-use"}""", 409)
        val vm = connection()
        vm.remove(fixtures.research)
        assertEquals(accessWords(R.string.access_conn_level_kept, "Research assistant"), vm.settled().problem)
    }

    @Test fun a_removed_connection_closes_its_page() {
        answer("POST /portal/api/access/revoke", """{"revoked":true}""")
        val vm = connection()
        vm.remove(null)
        assertNull(vm.state.await { it == null })
        assertTrue("POST /portal/api/access/revoke" in sent)
        assertFalse(sent.any { it.startsWith("DELETE") })
    }

    @Test fun removing_an_agent_that_would_get_the_default_asks_first() {
        answer("DELETE /admin/access/host-agents/agent-1", """{"error":"default-would-apply"}""", 409)
        answer("DELETE /admin/access/host-agents/agent-1?fallback=default")
        val vm = connection()
        val agent = fixtures.hosts().bindings[0].agents[0]
        vm.open(AccessHostChange.Agent(agent = agent))
        vm.removeAgent(agent)
        val asked = vm.settled()
        assertEquals(agent, asked.fallback)
        assertNull(asked.problem)
        assertEquals(AccessConnectionState.Page.CHANGE, asked.page)
        vm.removeAgent(agent, acceptingDefault = true)
        val removed = vm.settled()
        assertEquals(accessWords(R.string.access_host_agent_removed_default, "researcher-1", agent.person), removed.notice)
        assertEquals(AccessConnectionState.Page.HOST, removed.page)
    }

    @Test fun a_hooks_secret_leaves_with_its_page() {
        val hook = """{"url":"https://agents.example.com/omnesis","host":"agents.example.com"}"""
        answer("PUT /admin/access/connections/aurora/hook", """{"hook":$hook,"secret":"whsec_example"}""")
        val vm = connection()
        vm.show(AccessConnectionState.Page.HOOK)
        vm.setHook(" https://agents.example.com/omnesis ")
        assertEquals("whsec_example", vm.settled().hook.secret)
        vm.show(AccessConnectionState.Page.DETAIL)
        assertNull(vm.state.value?.hook?.secret)
    }

    @Test fun a_gateway_from_before_agent_hosts_offers_none() {
        routes.remove("GET /admin/access/host-identity")
        routes.remove("GET /admin/access/connections/aurora/hook")
        val vm = connection(hosts = null)
        vm.rename("Aurora")
        val state = vm.settled()
        assertNull(state.hosts)
        assertFalse(state.hook.available)
        assertNotNull(state.detail(fixtures.NOW))
    }

    @Test fun the_guide_reads_a_gateway_with_neither_relay_nor_tailscale() {
        val vm = models.open(AgentConnectViewModel(gateway()))
        vm.open()
        val state = vm.state.await { it?.overview != null }!!
        assertEquals(AgentLocation.AWAY, state.location)
        assertEquals(fixtures.OWN, state.address?.resource)
        assertFalse("GET /admin/tailscale" in sent)
    }

    @Test fun the_guide_allows_the_home_network_then_offers_its_address() {
        answer("PATCH /admin/remote-access")
        val vm = models.open(AgentConnectViewModel(gateway()))
        vm.open()
        vm.state.await { it?.overview != null }
        vm.choose(AgentLocation.HOME)
        assertTrue(vm.state.value!!.addresses.isEmpty())
        answer("GET /admin/access", OmnesisJson.encodeToString(fixtures.overview.copy(oauth = fixtures.addresses())))
        vm.allowHomeNetwork()
        assertEquals(fixtures.HOME, vm.state.await { it?.allowingHome == false && it.addresses.isNotEmpty() }?.address?.resource)
    }

    @Test fun an_agents_code_is_made_for_the_device_the_owner_chose() {
        answer("GET /admin/devices", """{"items":[{"id":"device-1","name":"Studio","kind":"agent","capabilities":{"agentIntegration":{"harness":"openclaw"}}}]}""")
        answer("POST /admin/devices/pair", """{"pairingCode":"FICTION-2486","expiresAt":1}""")
        val vm = models.open(AgentConnectViewModel(gateway()))
        vm.open()
        vm.state.await { it?.overview != null }
        vm.openAgent("openclaw")
        vm.state.await { it?.pairing?.devices?.size == 1 }
        vm.createPairingCode()
        assertFalse("Nothing is made before the owner says what for", "POST /admin/devices/pair" in sent)
        vm.changePairing { it.choose(AgentPairingState.Target.Device("device-1")) }
        vm.createPairingCode()
        val state = vm.state.await { it?.pairing?.pending != null }!!
        assertTrue("FICTION-2486" in state.setup!!.commands.last().value)
    }

    @Test fun an_integrations_level_that_changed_is_read_again() {
        answer("PUT /admin/access/devices/device-speaker/level", """{"error":"stale-revision"}""", 409)
        val vm = models.open(IntegrationLevelViewModel(gateway()))
        vm.open(IntegrationLevelTarget("device-speaker", "Kitchen speaker", null))
        vm.state.await { it?.overview != null }
        vm.select("level-research")
        vm.save()
        assertEquals(accessWords(R.string.access_integration_level_changed), vm.state.await { it?.problem != null }?.problem)
        answer("PUT /admin/access/devices/device-speaker/level")
        vm.state.await { it?.canSave == true }
        vm.save()
        assertTrue(vm.state.await { it?.saved == true }!!.saved)
    }
}
