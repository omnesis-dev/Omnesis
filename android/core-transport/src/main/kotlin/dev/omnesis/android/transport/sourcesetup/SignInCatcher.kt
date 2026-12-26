// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import java.io.IOException
import java.net.BindException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Listens on this device for the redirect of one sign-in, and answers the browser that brings it.
 *
 * It lives until [close], which whoever opened it calls once the sign-in is over. A request that is
 * not this sign-in's redirect is answered with 404 and changes nothing.
 */
class SignInCatcher private constructor(
    val plan: CatchPlan,
    private val sockets: List<ServerSocket>,
    private val pages: Pages,
    private val onReturn: (SignInReturn) -> Unit,
) : AutoCloseable {
    /** What the browser shows once the sign-in has come back. */
    data class Page(val title: String, val text: String)

    data class Pages(val done: Page, val refused: Page)

    private val hasReturned = AtomicBoolean()

    /** The connections that have not asked for anything yet. */
    private val waiting: MutableSet<Socket> = ConcurrentHashMap.newKeySet()
    private val answering = ThreadPoolExecutor(0, MAX_CONNECTIONS, 5, TimeUnit.SECONDS, SynchronousQueue()) { work ->
        Thread(work, "sign-in-answer").apply { isDaemon = true }
    }

    private val accepting = sockets.map { socket -> thread(isDaemon = true, name = "sign-in-return") { accept(socket) } }

    /**
     * Stops listening; the address is free for the next sign-in once this returns. An answer that is
     * on its way to the browser still gets there.
     */
    override fun close() {
        sockets.forEach { runCatching { it.close() } }
        // The system holds a closed socket's address for as long as a thread waits on it.
        accepting.forEach { it.join(CLOSE_TIMEOUT_MS) }
        // A browser keeps the spare connections it opened, and would send the next sign-in's redirect
        // down one of them, to be turned away as not being this one's.
        waiting.forEach { if (waiting.remove(it)) runCatching { it.close() } }
        answering.shutdown()
    }

    private fun accept(socket: ServerSocket) {
        while (!socket.isClosed) {
            val connection = try {
                socket.accept()
            } catch (_: IOException) {
                // A connection that was gone before it was taken; a closed socket ends the loop.
                if (!socket.isClosed) Thread.sleep(ACCEPT_PAUSE_MS)
                continue
            }
            waiting += connection
            try {
                answering.execute { connection.use(::answer) }
            } catch (_: RejectedExecutionException) {
                waiting -= connection
                runCatching { connection.close() }
            }
        }
    }

    private fun answer(connection: Socket) {
        try {
            val head = try {
                connection.readHead()
            } finally {
                waiting -= connection
            } ?: return
            val back = head.signInReturn()
            val output = connection.getOutputStream()
            output.write(response(back))
            output.flush()
            // The browser has its page before the app comes to the front over it.
            connection.shutdownOutput()
            if (back != null && hasReturned.compareAndSet(false, true)) onReturn(back)
        } catch (_: IOException) {
            // The browser went away.
        }
    }

    /** The request line and headers, or null when they do not arrive whole and in time. */
    private fun Socket.readHead(): String? {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(READ_TIMEOUT_MS)
        val input = getInputStream()
        val bytes = ByteArray(MAX_HEAD)
        var size = 0
        while (size < bytes.size) {
            val left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
            if (left <= 0) return null
            soTimeout = left.toInt()
            val read = input.read(bytes, size, bytes.size - size)
            if (read < 0) return null
            size += read
            val text = String(bytes, 0, size, Charsets.ISO_8859_1)
            val end = text.indexOf("\r\n\r\n")
            if (end >= 0) return text.substring(0, end)
        }
        return null
    }

    private fun String.signInReturn(): SignInReturn? {
        val lines = split("\r\n")
        val request = lines.first().split(' ')
        val hosts = lines.drop(1).filter { it.substringBefore(':').equals("host", ignoreCase = true) }
        if (request.size != 3 || hosts.size != 1) return null
        return SignInReturns.read(plan, request[0], hosts.single().substringAfter(':').trim(), request[1])
    }

    private fun response(back: SignInReturn?): ByteArray {
        val body = when (back) {
            null -> ""
            is SignInReturn.Code -> html(pages.done)
            is SignInReturn.Refused -> html(pages.refused)
        }.toByteArray()
        val head = listOf(
            if (back == null) "HTTP/1.1 404 Not Found" else "HTTP/1.1 200 OK",
            "Content-Type: text/html; charset=utf-8",
            "Content-Length: ${body.size}",
            "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'",
            "Cache-Control: no-store",
            "Referrer-Policy: no-referrer",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
        ).joinToString("\r\n", postfix = "\r\n\r\n")
        return head.toByteArray() + body
    }

    companion object {
        private const val MAX_CONNECTIONS = 16
        private const val MAX_HEAD = 16_384
        private const val READ_TIMEOUT_MS = 10_000L
        private const val ACCEPT_PAUSE_MS = 50L
        private const val CLOSE_TIMEOUT_MS = 1_000L

        /**
         * Starts listening for [plan], or answers null when its address is taken. [onReturn] is
         * called once, on a thread of the listener.
         *
         * `localhost` is both an IPv4 and an IPv6 address and a browser may try either, so both
         * have to be free. A device without IPv6 has only the first.
         */
        fun listen(plan: CatchPlan, pages: Pages, onReturn: (SignInReturn) -> Unit): SignInCatcher? {
            val hosts = when (plan.host) {
                "localhost" -> listOf("127.0.0.1", "::1")
                "[::1]" -> listOf("::1")
                else -> listOf("127.0.0.1")
            }
            val sockets = mutableListOf<ServerSocket>()
            for (host in hosts) {
                val socket = ServerSocket()
                try {
                    // A sign-in tried again right after another finds its address in TIME_WAIT.
                    socket.reuseAddress = true
                    socket.bind(InetSocketAddress(InetAddress.getByName(host), plan.port), MAX_CONNECTIONS)
                    sockets += socket
                } catch (error: IOException) {
                    socket.close()
                    if (host == "::1" && sockets.isNotEmpty() && error.isWithoutAddress()) continue
                    sockets.forEach { it.close() }
                    return null
                }
            }
            return SignInCatcher(plan, sockets, pages, onReturn)
        }

        /** Whether the device has no such address, rather than the address being in use. */
        private fun IOException.isWithoutAddress(): Boolean {
            val reasons = generateSequence<Throwable>(this) { it.cause }.mapNotNull { it.message }.joinToString(" ")
            return (this is BindException || this is SocketException) &&
                listOf("EADDRNOTAVAIL", "EAFNOSUPPORT", "Cannot assign requested address", "not supported").any { it in reasons }
        }

        private fun html(page: Page): String =
            """<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">""" +
                "<title>${escaped(page.title)}</title><style>:root{color-scheme:light dark}" +
                "body{font:17px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto 0;padding:0 1.5rem}" +
                "h1{font-size:1.5rem}</style><h1>${escaped(page.title)}</h1><p>${escaped(page.text)}</p>"

        private fun escaped(text: String): String =
            text.replace(Regex("[&<>\"']")) { "&#${it.value.single().code};" }
    }
}
