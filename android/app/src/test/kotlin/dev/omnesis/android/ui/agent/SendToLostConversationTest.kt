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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Sending into a conversation the gateway does not know. One it let go of while nobody used it
 * is opened again and sent to; one that was deleted elsewhere is said to be gone, and the new
 * conversation takes the message. All fixture data is invented.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class SendToLostConversationTest {
    private lateinit var server: MockWebServer
    private lateinit var coord: AgentCoordinator
    private val sends = CopyOnWriteArrayList<String>()

    /** What opening the conversation again answers with. */
    @Volatile private var reopenStatus = 200
    @Volatile private var live = false

    @Before fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty().substringBefore("?")
                val unknown = MockResponse().setResponseCode(404).setBody("""{"error":"no session conv_a"}""")
                return when {
                    path.endsWith("/submissions") || path.endsWith("/messages") -> {
                        sends += path.substringAfterLast("/")
                        when {
                            !live -> unknown
                            path.endsWith("/messages") -> MockResponse().setBody("""{"messageId":"m-1","userMessageId":"u-1"}""")
                            else -> MockResponse().setResponseCode(202)
                                .setBody("""{"submission":{"id":"c-1","text":"When do we arrive?","status":"running"},"busy":true,"queuedMessages":[]}""")
                        }
                    }
                    path == "/agent/sessions" && reopenStatus == 200 -> {
                        live = true
                        MockResponse().setBody("""{"sessionId":"conv_a","model":"m","backend":"b"}""")
                    }
                    path == "/agent/sessions" ->
                        MockResponse().setResponseCode(reopenStatus).setBody("""{"error":"no conversation conv_a"}""")
                    path.endsWith("/controls") && live -> MockResponse().setBody("""{"busy":false,"queuedMessages":[]}""")
                    path == "/agent/conversations" -> MockResponse().setBody("""{"conversations":[],"nextCursor":null}""")
                    else -> unknown
                }
            }
        }
        server.start()
    }

    @After fun tearDown() {
        // A request still under way comes back on the main dispatcher, so the coordinator's work
        // has to end before that is reset.
        coord.teardown()
        val scope = AgentCoordinator::class.java.getDeclaredField("scope").apply { isAccessible = true }
        try {
            runBlocking {
                val job = checkNotNull((scope.get(coord) as CoroutineScope).coroutineContext[Job])
                withTimeout(5_000) { job.cancelAndJoin() }
            }
        } finally {
            server.shutdown()
            Dispatchers.resetMain()
        }
    }

    private fun open(controls: Boolean) {
        coord = AgentCoordinator()
        val url = server.url("/").toString()
        coord.attachForTesting(
            AgentClient(GatewayHttp(OkHttpClient(), url, "tok")),
            AgentEventSource(OkHttpClient(), url, "tok"),
            AgentCoordinator.UiState(hasClient = true, sessionId = "conv_a", controlsAvailable = controls),
        )
    }

    /** Sends the way the composer does. */
    private fun send(text: String) {
        coord.updateDraft(text, null)
        coord.send(text)
        coord.finishDraftSubmission()
    }

    private fun await(predicate: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + 5_000
        while (System.currentTimeMillis() < deadline) {
            if (predicate()) return true
            Thread.sleep(15)
        }
        return predicate()
    }

    private fun assertGoneAndCarried() {
        assertTrue(await { coord.state.value.conversationMissing })
        assertEquals("conv_a", coord.state.value.sessionId)
        coord.newConversation()
        assertNull(coord.state.value.sessionId)
        assertFalse(coord.state.value.conversationMissing)
        assertEquals("When do we arrive?", coord.state.value.composer.text)
        assertTrue(coord.state.value.composer.pending.isEmpty())
    }

    @Test fun a_deleted_conversation_is_said_to_be_gone_and_the_new_one_takes_the_message() {
        reopenStatus = 404
        open(controls = true)
        send("When do we arrive?")
        assertGoneAndCarried()
        assertEquals(listOf("submissions"), sends)
    }

    /** The controls of a deleted conversation are gone too, so a later send takes the plain route. */
    @Test fun a_deleted_conversation_whose_controls_were_read_since_is_gone_too() {
        reopenStatus = 404
        open(controls = false)
        send("When do we arrive?")
        assertGoneAndCarried()
        assertEquals(listOf("messages"), sends)
    }

    @Test fun a_conversation_the_gateway_let_go_of_is_opened_again_and_sent_to_once() {
        open(controls = true)
        send("When do we arrive?")
        assertTrue(await { sends.size == 2 && coord.state.value.composer.pending.isEmpty() })
        assertEquals(listOf("submissions", "submissions"), sends)
        assertFalse(coord.state.value.conversationMissing)
        assertNull(coord.state.value.chat.lastTurnError)
        assertEquals("", coord.state.value.composer.text)
        assertEquals(listOf("When do we arrive?"), coord.state.value.chat.turns.map { (it as AgentTurn.User).text })
    }

    @Test fun the_plain_route_opens_it_again_too() {
        open(controls = false)
        send("When do we arrive?")
        assertTrue(await { sends.size == 2 && coord.state.value.composer.pending.isEmpty() })
        assertFalse(coord.state.value.conversationMissing)
        assertEquals("", coord.state.value.composer.text)
        assertEquals(1, coord.state.value.chat.turns.size)
    }

    @Test fun another_refusal_leaves_the_conversation_open_with_the_message_to_retry() {
        reopenStatus = 500
        open(controls = true)
        send("When do we arrive?")
        assertTrue(await { coord.state.value.fatalError != null })
        assertFalse(coord.state.value.conversationMissing)
        assertEquals("When do we arrive?", coord.state.value.composer.pending.single().text)
    }
}
