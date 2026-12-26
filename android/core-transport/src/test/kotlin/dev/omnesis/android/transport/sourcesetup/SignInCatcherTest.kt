// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** The listener on real sockets, spoken to as a browser would. */
class SignInCatcherTest {
    private val plan = CatchPlan("localhost", freePort(), "/oauth2callback", "s-1")
    private val pages = SignInCatcher.Pages(
        SignInCatcher.Page("Back to <Omnesis>", "Almost done."),
        SignInCatcher.Page("Declined", "Nothing was connected."),
    )
    private val returned = LinkedBlockingQueue<SignInReturn>()
    private val open = mutableListOf<SignInCatcher>()

    @After
    fun closeAll() = open.forEach { it.close() }

    private fun freePort() = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }

    private fun listen() = SignInCatcher.listen(plan, pages, returned::add)?.also { open += it }

    private fun request(text: String, address: String = "127.0.0.1"): String =
        Socket(InetAddress.getByName(address), plan.port).use { socket ->
            socket.soTimeout = 15_000
            socket.getOutputStream().write(text.toByteArray())
            socket.getInputStream().readBytes().decodeToString()
        }

    private fun get(target: String, host: String = "localhost:${plan.port}", address: String = "127.0.0.1") =
        request("GET $target HTTP/1.1\r\nHost: $host\r\nAccept: text/html\r\n\r\n", address)

    private fun nextReturn() = returned.poll(5, TimeUnit.SECONDS)

    @Test
    fun `answers the redirect with a page that holds nothing of it`() {
        listen()
        val answer = get("/oauth2callback?code=fictional-code&state=s-1&scope=read")
        assertTrue(answer.startsWith("HTTP/1.1 200 OK\r\n"))
        assertTrue("Cache-Control: no-store" in answer)
        assertTrue("Referrer-Policy: no-referrer" in answer)
        assertTrue("Content-Security-Policy: default-src 'none'" in answer)
        assertTrue("Back to &#60;Omnesis&#62;" in answer)
        assertFalse("fictional-code" in answer || "s-1" in answer || "<script" in answer)
        val code = nextReturn() as SignInReturn.Code
        assertEquals("fictional-code" to "read", code.code to code.scope)
    }

    @Test
    fun `reports a refusal with its own page`() {
        listen()
        assertTrue("Nothing was connected." in get("/oauth2callback?error=access_denied&state=s-1"))
        assertEquals(SignInReturn.Refused(denied = true), nextReturn())
    }

    @Test
    fun `keeps listening through requests that are not the redirect`() {
        listen()
        for (answer in listOf(
            get("/favicon.ico"),
            get("/oauth2callback?code=abc&state=other"),
            get("/oauth2callback?code=abc&state=s-1", host = "attacker.example.com:${plan.port}"),
            request("GET /oauth2callback?code=abc&state=s-1 HTTP/1.1\r\n\r\n"),
            request("nonsense\r\n\r\n"),
        )) {
            assertTrue(answer, answer.startsWith("HTTP/1.1 404 "))
        }
        assertTrue(returned.isEmpty())
        get("/oauth2callback?code=abc&state=s-1")
        assertNotNull(nextReturn())
    }

    @Test
    fun `a silent connection does not hold up the redirect`() {
        listen()
        // Browsers open spare connections they may never use.
        val spare = List(3) { Socket(InetAddress.getByName("127.0.0.1"), plan.port) }
        try {
            get("/oauth2callback?code=abc&state=s-1")
            assertNotNull(nextReturn())
        } finally {
            spare.forEach { it.close() }
        }
    }

    @Test
    fun `too long a request is dropped`() {
        listen()
        val answer = runCatching { get("/oauth2callback?code=abc&state=s-1&x=${"x".repeat(20_000)}") }.getOrDefault("")
        assertFalse("200 OK" in answer)
        assertTrue(returned.isEmpty())
    }

    @Test
    fun `one sign-in comes back once`() {
        listen()
        repeat(2) { get("/oauth2callback?code=abc&state=s-1") }
        assertNotNull(nextReturn())
        assertNull(returned.poll(200, TimeUnit.MILLISECONDS))
    }

    @Test
    fun `localhost is heard on both of its addresses`() {
        if (runCatching { ServerSocket(0, 1, InetAddress.getByName("::1")).close() }.isFailure) return
        listen()
        get("/oauth2callback?code=abc&state=s-1", address = "::1")
        assertNotNull(nextReturn())
    }

    @Test
    fun `a taken address holds nothing`() {
        for (address in listOf("127.0.0.1", "::1")) {
            val other = ServerSocket()
            if (runCatching { other.bind(InetSocketAddress(InetAddress.getByName(address), plan.port)) }.isFailure) continue
            other.use { assertNull(address, listen()) }
            // Neither address is still held by the attempt.
            listen().also { assertNotNull(it) }?.close()
        }
    }

    @Test
    fun `the address can be listened on again as soon as it is closed`() = repeat(500) {
        checkNotNull(listen()) { "refused after closing $it times" }.close()
    }

    @Test
    fun `a spare connection ends with the listener it was opened to`() {
        val catcher = checkNotNull(listen())
        Socket(InetAddress.getByName("127.0.0.1"), plan.port).use { spare ->
            // Answered after the spare one was taken.
            get("/favicon.ico")
            catcher.close()
            spare.soTimeout = 2_000
            assertTrue(runCatching { spare.getInputStream().read() }.getOrElse { if (it is SocketTimeoutException) 0 else -1 } == -1)
        }
    }

    @Test
    fun `closing frees the address at once`() {
        repeat(3) {
            val catcher = checkNotNull(listen())
            get("/oauth2callback?code=abc&state=s-1")
            assertNotNull(nextReturn())
            catcher.close()
            assertTrue(runCatching { get("/oauth2callback?code=abc&state=s-1") }.exceptionOrNull() is ConnectException)
        }
    }
}
