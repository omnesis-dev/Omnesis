// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.routing

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.dto.SourceFilter
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.tls.LeafCertPinner
import dev.omnesis.android.transport.tls.PinnedOkHttp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Dns
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.time.Duration
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class DirectGatewayReadRecoveryTest {
    @Test
    fun `routed GET recovers when a reused connection closes before response headers`() = runTest {
        fixture { server, client, _, origin ->
            assertFalse(client.retryOnConnectionFailure)
            val calls = AtomicInteger()
            val budget = AtomicLong()
            val measured = client.newBuilder().callTimeout(Duration.ofSeconds(2))
                .eventListener(object : EventListener() {
                    override fun callStart(call: Call) {
                        calls.incrementAndGet()
                        budget.set(call.timeout().timeoutNanos())
                    }
                }).build()
            val http = GatewayHttp(measured, origin, "fictional-token")
            warm(server, http, origin)
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setBody("recovered"))
            assertEquals("recovered", http.execute(request(origin)))
            assertEquals(2, calls.get()) // One warm call, one recovering call.
            assertEquals(TimeUnit.SECONDS.toNanos(2), budget.get())
            assertEquals(0, server.takeRequest(1, TimeUnit.SECONDS)!!.sequenceNumber)
            assertEquals(1, server.takeRequest(1, TimeUnit.SECONDS)!!.sequenceNumber)
            assertEquals(0, server.takeRequest(1, TimeUnit.SECONDS)!!.sequenceNumber)
        }
    }

    @Test
    fun `read-only filter POSTs recover a stale connection without changing their policy body`() = runTest {
        fixture { server, _, http, origin ->
            warm(server, http, origin)
            server.takeRequest(1, TimeUnit.SECONDS)!!
            val admin = AdminClient(http)
            val policy = SourceFilter.empty("chat:fictional/account", "draft", "answer")
            val reads: List<Pair<String, suspend () -> Unit>> = listOf(
                "preview" to { admin.filterPreview(policy); Unit },
                "unchecked" to { admin.filterUnchecked(policy, "next-page"); Unit },
                "identifiers" to { admin.checkFilterIdentifier("email", "maya@example.com"); Unit },
            )
            for ((endpoint, read) in reads) {
                server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
                server.enqueue(MockResponse().setBody(when (endpoint) {
                    "preview" -> """{"status":"ready","sourceId":"chat:fictional/account"}"""
                    "unchecked" -> """{"sourceId":"chat:fictional/account","items":[],"nextCursor":null}"""
                    else -> """{"identifier":{"type":"email","value":"maya@example.com"}}"""
                }))
                read()
                val first = server.takeRequest(1, TimeUnit.SECONDS)!!
                val replay = server.takeRequest(1, TimeUnit.SECONDS)!!
                assertEquals("POST", first.method)
                assertTrue(first.path!!.endsWith("/$endpoint"))
                assertEquals(first.path, replay.path)
                assertEquals(first.body.readUtf8(), replay.body.readUtf8())
                assertEquals("Bearer fictional-token", replay.getHeader("Authorization"))
                assertEquals(0, replay.sequenceNumber)
            }
            assertEquals(7, server.requestCount)
        }
    }

    @Test
    fun `cancelling a read-only filter POST does not create a replacement call`() = runTest {
        fixture { server, _, http, origin ->
            warm(server, http, origin)
            server.takeRequest(1, TimeUnit.SECONDS)!!
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            val reading = launch { AdminClient(http).filterUnchecked(SourceFilter.empty("chat:fictional", "draft", "answer")) }
            withContext(Dispatchers.IO) { assertEquals("POST", server.takeRequest(2, TimeUnit.SECONDS)!!.method) }
            reading.cancelAndJoin()
            assertTrue(reading.isCancelled)
            assertNull(withContext(Dispatchers.IO) { server.takeRequest(100, TimeUnit.MILLISECONDS) })
        }
    }

    @Test
    fun `routed HEAD uses the same safe recovery`() = runTest {
        fixture { server, _, http, origin ->
            warm(server, http, origin)
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setHeader("Content-Length", 0))
            assertEquals("", http.execute(request(origin).newBuilder().head().build()))
            assertEquals("GET", server.takeRequest(1, TimeUnit.SECONDS)!!.method)
            assertEquals("HEAD", server.takeRequest(1, TimeUnit.SECONDS)!!.method)
            assertEquals("HEAD", server.takeRequest(1, TimeUnit.SECONDS)!!.method)
        }
    }

    @Test
    fun `routed POST is never replayed after the server receives its body`() = runTest {
        fixture { server, _, http, origin ->
            warm(server, http, origin)
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setBody("must remain unused"))
            val write = request(origin).newBuilder().post("fictional write".toRequestBody()).build()
            var failure: Throwable? = null
            try { http.execute(write) } catch (error: GatewayException.Network) { failure = error }
            assertTrue(failure is GatewayException.Network)
            server.takeRequest(1, TimeUnit.SECONDS)!!
            val received = server.takeRequest(1, TimeUnit.SECONDS)!!
            assertEquals("POST", received.method)
            assertEquals("fictional write", received.body.readUtf8())
            assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS))
        }
    }

    @Test
    fun `cancelling a pooled safe read cancels its call without a replacement request`() = runTest {
        fixture { server, _, http, origin ->
            warm(server, http, origin)
            server.takeRequest(1, TimeUnit.SECONDS)!!
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            val reading = launch { http.execute(request(origin)) }
            withContext(Dispatchers.IO) { assertEquals("GET", server.takeRequest(2, TimeUnit.SECONDS)!!.method) }
            reading.cancelAndJoin()
            assertTrue(reading.isCancelled)
            assertNull(withContext(Dispatchers.IO) { server.takeRequest(100, TimeUnit.MILLISECONDS) })
        }
    }

    @Test
    fun `safe read recovery preserves a rejected public key without another TLS attempt`() = runTest {
        val leaf = HeldCertificate.Builder().addSubjectAlternativeName("gateway.example.test").build()
        val other = HeldCertificate.Builder().build()
        MockWebServer().use { server ->
            server.useHttps(HandshakeCertificates.Builder().heldCertificate(leaf).build().sslSocketFactory(), false)
            server.start()
            val failures = AtomicInteger()
            val client = PinnedOkHttp.build(spkiFingerprint = LeafCertPinner.sha256Hex(other.certificate.publicKey.encoded),
                requirePin = true, host = "gateway.example.test").newBuilder()
                .retryOnConnectionFailure(false)
                .dns(object : Dns {
                    override fun lookup(hostname: String) = listOf(InetAddress.getByName("127.0.0.1"))
                })
                .eventListener(object : EventListener() {
                    override fun connectFailed(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy,
                                               protocol: Protocol?, ioe: IOException) { failures.incrementAndGet() }
                }).build()
            try {
                val origin = "https://gateway.example.test:${server.port}"
                var failure: Throwable? = null
                try { GatewayHttp(client, origin, null).execute(request(origin)) }
                catch (error: GatewayException.Network) { failure = error }
                assertTrue(failure is GatewayException.Network)
                assertEquals(1, failures.get())
                assertEquals(0, server.requestCount)
            } finally { client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown() }
        }
    }

    private fun request(origin: String) = Request.Builder().url("$origin/inventory").build()

    private suspend fun warm(server: MockWebServer, http: GatewayHttp, origin: String) {
        server.enqueue(MockResponse().setBody("warm"))
        assertEquals("warm", http.execute(request(origin)))
    }

    private suspend fun fixture(block: suspend (MockWebServer, OkHttpClient, GatewayHttp, String) -> Unit) {
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("gateway.example.test").build()
        MockWebServer().use { server ->
            server.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
            server.protocols = listOf(Protocol.HTTP_1_1)
            server.start()
            val origin = "https://gateway.example.test:${server.port}"
            val route = DirectGatewayRoute.createValidated(origin,
                listOf(DirectGatewayCandidate("127.0.0.1", server.port)), allowLoopback = true)!!
            val client = PinnedOkHttp.build(spkiFingerprint = LeafCertPinner.sha256Hex(certificate.certificate.publicKey.encoded),
                requirePin = true, host = "gateway.example.test", requireCertificateValidity = true, directRoute = route)
                .newBuilder().protocols(listOf(Protocol.HTTP_1_1)).build()
            try { block(server, client, GatewayHttp(client, origin, "fictional-token"), origin) }
            finally {
                route.retire()
                client.connectionPool.evictAll()
                client.dispatcher.executorService.shutdown()
            }
        }
    }
}
