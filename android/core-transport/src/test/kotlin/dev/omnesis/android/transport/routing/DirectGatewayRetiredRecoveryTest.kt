// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.routing

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.tls.LeafCertPinner
import dev.omnesis.android.transport.tls.PinnedOkHttp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Dispatcher
import okhttp3.EventListener
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class DirectGatewayRetiredRecoveryTest {
    @Test
    fun `retiring between pooled EOF and replacement connect reports IO without an uncaught runtime`() = runTest {
        val uncaught = LinkedBlockingQueue<Throwable>()
        val executor = ThreadPoolExecutor(0, Int.MAX_VALUE, 60, TimeUnit.SECONDS,
            SynchronousQueue(), { action -> Thread(action, "synthetic-route-recovery").apply {
                uncaughtExceptionHandler = Thread.UncaughtExceptionHandler { _, error -> uncaught.add(error) }
            } })
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("gateway.example.test").build()
        MockWebServer().use { server ->
            server.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
            server.protocols = listOf(Protocol.HTTP_1_1)
            server.start()
            val origin = "https://gateway.example.test:${server.port}"
            val route = DirectGatewayRoute.createValidated(origin,
                listOf(DirectGatewayCandidate("127.0.0.1", server.port)), allowLoopback = true)!!
            val connects = AtomicInteger()
            val client = PinnedOkHttp.build(spkiFingerprint = LeafCertPinner.sha256Hex(certificate.certificate.publicKey.encoded),
                requirePin = true, host = "gateway.example.test", requireCertificateValidity = true, directRoute = route)
                .newBuilder().protocols(listOf(Protocol.HTTP_1_1)).dispatcher(Dispatcher(executor))
                .eventListener(object : EventListener() {
                    override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) {
                        // OkHttp emits this immediately before Socket.connect, on the recovery attempt.
                        if (connects.incrementAndGet() == 2) route.retire()
                    }
                }).build()
            try {
                val http = GatewayHttp(client, origin, "fictional-token")
                val request = Request.Builder().url("$origin/inventory").build()
                server.enqueue(MockResponse().setBody("warm"))
                assertEquals("warm", http.execute(request))
                server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
                server.enqueue(MockResponse().setBody("must remain unused"))
                var failure: Throwable? = null
                try { http.execute(request) } catch (error: GatewayException.Network) { failure = error }
                assertTrue(failure is GatewayException.Network)
                assertEquals(2, connects.get())
                assertEquals(2, server.requestCount)
                val workerFailure = withContext(Dispatchers.IO) { uncaught.poll(1, TimeUnit.SECONDS) }
                assertNull("No runtime exception may escape the call executor", workerFailure)
            } finally {
                route.retire()
                client.connectionPool.evictAll()
                executor.shutdown()
                withContext(Dispatchers.IO) { executor.awaitTermination(2, TimeUnit.SECONDS) }
            }
        }
    }
}
