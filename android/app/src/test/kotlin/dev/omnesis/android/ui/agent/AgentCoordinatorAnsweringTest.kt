// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import dev.omnesis.android.transport.client.AgentClient
import dev.omnesis.android.transport.client.AgentEventSource
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.concurrent.atomic.AtomicInteger

/** Which conversations in the list are marked as answering. All fixture data is invented. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class AgentCoordinatorAnsweringTest {
    private val main = UnconfinedTestDispatcher()
    private lateinit var server: MockWebServer
    /** What the gateway says of conv_b: answering, done, or not known. */
    @Volatile private var controls: MockResponse = busy(true)
    private val checks = AtomicInteger()
    private val coordinators = mutableListOf<AgentCoordinator>()

    @Before fun setUp() {
        Dispatchers.setMain(main)
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path ?: ""
                return when {
                    path.endsWith("/sessions/conv_b/controls") -> {
                        checks.incrementAndGet()
                        controls
                    }
                    path.startsWith("/agent/events") -> MockResponse().setResponseCode(200).setBody("")
                    path.startsWith("/agent/sessions") ->
                        MockResponse().setBody(
                            """{"sessionId":"conv_a","model":"m","backend":"b","title":"Permit decision"}""",
                        )
                    path.startsWith("/agent/conversations") ->
                        MockResponse().setBody("""{"conversations":[],"nextCursor":null}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
    }

    @After fun tearDown() {
        // Observing a server request does not await its response coroutine. Stop and join
        // every owned job before replacing Main, including mark/resume jobs that teardown
        // does not track. Keep this lifecycle access in the fixture, not the product API.
        val scopeField = AgentCoordinator::class.java.getDeclaredField("scope").apply {
            isAccessible = true
        }
        try {
            coordinators.forEach { it.teardown() }
            runBlocking {
                withTimeout(5_000) {
                    coordinators.forEach { coordinator ->
                        val scope = scopeField.get(coordinator) as CoroutineScope
                        checkNotNull(scope.coroutineContext[Job]).cancelAndJoin()
                    }
                }
            }
        } finally {
            try {
                server.shutdown()
            } finally {
                Dispatchers.resetMain()
            }
        }
    }

    private fun coordinator() = AgentCoordinator().also { coordinators += it }

    private fun client() = AgentClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))
    private fun eventSource() = AgentEventSource(OkHttpClient(), server.url("/").toString(), "tok")

    /** The time between two checks passes at once; the gateway's answers arrive in their own time. */
    private fun await(timeoutMs: Long = 10_000, predicate: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (predicate()) return true
            main.scheduler.advanceTimeBy(1_000)
            Thread.sleep(15)
        }
        return predicate()
    }

    private fun busy(answering: Boolean) = MockResponse().setBody("""{"sessionId":"conv_b","busy":$answering}""")

    /** conv_b was left while its answer was being written; conv_a is on the surface. */
    private fun leftAnswering() = coordinator().apply {
        attachForTesting(
            client(), eventSource(),
            AgentCoordinator.UiState(hasClient = true, sessionId = "conv_a", answeringConversations = setOf("conv_b")),
        )
    }

    @Test
    fun a_conversation_left_mid_answer_stays_marked_until_its_answer_ends() {
        val coord = leftAnswering()
        assertTrue(await { checks.get() >= 1 })
        assertEquals(setOf("conv_b"), coord.state.value.answeringConversations)
        controls = busy(false)
        assertTrue(await { coord.state.value.answeringConversations.isEmpty() })
    }

    @Test
    fun a_failed_check_keeps_the_mark_and_a_conversation_the_gateway_dropped_loses_it() {
        controls = MockResponse().setResponseCode(500)
        val coord = leftAnswering()
        assertTrue(await { checks.get() >= 1 })
        assertEquals(setOf("conv_b"), coord.state.value.answeringConversations)
        controls = MockResponse().setResponseCode(404)
        assertTrue(await { coord.state.value.answeringConversations.isEmpty() })
    }
}
