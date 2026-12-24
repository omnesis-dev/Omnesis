// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.settings

import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.http.GatewayHttp
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import java.util.Collections

/** A gateway answering by "METHOD /path". Several replies are given in turn; the last one stays. */
class FakeSettingsGateway : AutoCloseable {
    private val server = MockWebServer()
    private val replies = Collections.synchronizedMap(mutableMapOf<String, List<MockResponse>>())

    /** What was asked, as "METHOD /path body". */
    val asked: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val last: String get() = asked.last()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val route = "${request.method} ${request.path}"
                asked += "$route ${request.body.readUtf8()}".trim()
                val queue = replies[route] ?: return reply("""{"error":"Not found"}""", 404)
                if (queue.size > 1) replies[route] = queue.drop(1)
                return queue.first()
            }
        }
        server.start()
    }

    val client = GatewaySettingsClient(
        GatewayHttp(OkHttpClient.Builder().retryOnConnectionFailure(false).build(), server.url("/").toString(), "tok"),
    )

    fun on(route: String, vararg answers: MockResponse) {
        replies[route] = answers.toList()
    }

    override fun close() = server.shutdown()
}

fun reply(body: String, status: Int = 200): MockResponse = MockResponse().setResponseCode(status).setBody(body)

fun dropped(): MockResponse = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
