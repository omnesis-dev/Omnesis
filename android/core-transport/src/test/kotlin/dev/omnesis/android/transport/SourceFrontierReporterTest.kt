// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.client.AnalyticsClient
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.http.GatewayHttp
import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class SourceFrontierReporterTest {
    private lateinit var server: MockWebServer
    private val started = Instant.parse("2030-01-02T03:04:05.678912Z")

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun reporter() = SourceFrontierReporter(
        "example-source:local",
        AnalyticsClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok")),
    ) { started.plusSeconds(60) }

    @Test
    fun `an empty queue is left out and times are UTC`() = runTest {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        reporter().report(started)
        val request = server.takeRequest()
        assertEquals("POST /sync-state/example-source:local/frontier", "${request.method} ${request.path}")
        assertEquals(
            OmnesisJson.parseToJsonElement(
                """{"readStartedAt":"2030-01-02T03:04:05.678Z","sentAt":"2030-01-02T03:05:05.678Z","normalDelayMs":86400000}""",
            ),
            OmnesisJson.parseToJsonElement(request.body.readUtf8()),
        )
    }

    @Test
    fun `gaps and what waits travel with the report`() = runTest {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        reporter().report(started, listOf("Two albums"), queuedCount = 3, oldestQueuedAt = Instant.parse("2030-01-01T00:00:00Z"))
        assertEquals(
            OmnesisJson.parseToJsonElement(
                """{"readStartedAt":"2030-01-02T03:04:05.678Z","sentAt":"2030-01-02T03:05:05.678Z","normalDelayMs":86400000,
                   "gaps":["Two albums"],"queued":{"count":3,"oldestAt":"2030-01-01T00:00:00Z"}}""",
            ),
            OmnesisJson.parseToJsonElement(server.takeRequest().body.readUtf8()),
        )
    }

    @Test
    fun `what the phone gave up on is named after the other gaps`() = runTest {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))
        reporter().report(started, listOf("Two albums"), undelivered = true)
        val sent = OmnesisJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(
            listOf("Two albums", "Data this phone could not deliver"),
            sent["gaps"]!!.jsonArray.map { it.jsonPrimitive.content },
        )
    }

    @Test
    fun `a gateway that takes no reports is asked once`() = runTest {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"not found"}"""))
        val reporter = reporter()
        reporter.report(started)
        reporter.report(started)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `a failure is dropped and the next pass asks again`() = runTest {
        server.enqueue(MockResponse().setResponseCode(500))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        server.enqueue(MockResponse().setBody("not json"))
        val reporter = reporter()
        repeat(3) { reporter.report(started) }
        assertEquals(3, server.requestCount)
    }
}
