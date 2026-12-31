// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.http

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.Whoami
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.Buffer
import okio.ForwardingSource
import okio.buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class GatewayHttpTest {

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun http(token: String? = "tok") =
        GatewayHttp(OkHttpClient(), server.url("/").toString(), token)

    @Test
    fun interrupted_body_preserves_network_origin_or_known_refusal() = runTest {
        for (status in listOf(200, 401, 403, 409)) {
            server.enqueue(
                MockResponse().setResponseCode(status).setBody("incomplete")
                    .setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY),
            )
            val error = runCatching { http().getJson<Whoami>("whoami") }.exceptionOrNull()
            when (status) {
                200 -> assertEquals(GatewayException.Network::class.java, error?.javaClass)
                401 -> assertEquals(GatewayException.Unauthorized::class.java, error?.javaClass)
                403 -> assertEquals(GatewayException.Forbidden::class.java, error?.javaClass)
                409 -> {
                    org.junit.Assert.assertTrue(error is java.io.IOException)
                    assertEquals("Gateway error response was interrupted", error?.message)
                }
            }
        }
    }

    @Test
    fun get_success_decodes_and_sends_bearer() = runTest {
        server.enqueue(MockResponse().setBody("""{"tokenId":"t1","deviceId":"d1","scopes":["read","write"]}"""))
        val who: Whoami = http().getJson("whoami")
        assertEquals("t1", who.tokenId)
        assertEquals(listOf("read", "write"), who.scopes)

        val recorded = server.takeRequest()
        assertEquals("/whoami", recorded.path)
        assertEquals("Bearer tok", recorded.getHeader("Authorization"))
    }

    @Test
    fun maps_status_codes_to_typed_errors() = runTest {
        server.enqueue(MockResponse().setResponseCode(401))
        assertEquals(
            GatewayException.Unauthorized::class.java,
            runCatching { http().getJson<Whoami>("whoami") }.exceptionOrNull()?.javaClass,
        )

        server.enqueue(MockResponse().setResponseCode(404))
        assertEquals(
            GatewayException.NotFound::class.java,
            runCatching { http().getJson<Whoami>("whoami") }.exceptionOrNull()?.javaClass,
        )

        server.enqueue(MockResponse().setResponseCode(503).setBody("upstream down"))
        val err = runCatching { http().getJson<Whoami>("whoami") }.exceptionOrNull()
        assertEquals(GatewayException.ServerError::class.java, err?.javaClass)
        assertEquals(503, (err as GatewayException.ServerError).status)
    }

    @Test
    fun malformed_body_maps_to_decoding_error() = runTest {
        server.enqueue(MockResponse().setBody("not json at all"))
        val err = runCatching { http().getJson<Whoami>("whoami") }.exceptionOrNull()
        assertEquals(GatewayException.Decoding::class.java, err?.javaClass)
    }

    /** Answers every call at once, so a test decides what happens to the caller around the reply. */
    private class ReplyingCall(private val request: Request, private val beforeReply: () -> Unit) : Call by OkHttpClient().newCall(request) {
        val closed = CountDownLatch(1)

        override fun cancel() = Unit

        override fun enqueue(responseCallback: Callback) {
            beforeReply()
            val body = object : ForwardingSource(Buffer().writeUtf8("late")) {
                override fun close() {
                    closed.countDown()
                    super.close()
                }
            }.buffer().asResponseBody()
            val reply = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(body).build()
            responseCallback.onResponse(this, reply)
        }
    }

    @Test
    fun a_reply_to_a_caller_that_already_left_is_closed() = runTest {
        lateinit var waiting: Job
        val call = ReplyingCall(Request.Builder().url(server.url("/")).build()) { waiting.cancel() }
        waiting = launch(start = CoroutineStart.LAZY) { call.await() }
        waiting.join()
        assertTrue(waiting.isCancelled)
        assertTrue(call.closed.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun a_reply_is_closed_when_its_caller_leaves_before_reading_it() = runTest {
        lateinit var reply: () -> Unit
        val call = ReplyingCall(Request.Builder().url(server.url("/")).build()) {}
        val held = object : Call by call {
            override fun enqueue(responseCallback: Callback) { reply = { call.enqueue(responseCallback) } }
        }
        var read = false
        val waiting = launch(start = CoroutineStart.UNDISPATCHED) {
            held.await()
            read = true
        }
        reply()
        waiting.cancel()
        waiting.join()
        assertFalse(read)
        assertTrue(call.closed.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun a_reply_is_closed_when_its_caller_leaves_between_receiving_and_reading_it() = runTest {
        val call = ReplyingCall(Request.Builder().url(server.url("/")).build()) {}
        var read = false
        val waiting = launch {
            val reply = call.await()
            coroutineContext.cancel()
            reply.read { read = true }
        }
        waiting.join()
        assertFalse(read)
        assertTrue(call.closed.await(5, TimeUnit.SECONDS))
    }
}
