// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URLDecoder

/** Reading the addresses a sign-in goes through. */
object SignInAddress {
    /** What a pasted text came to: a code, or why it holds none. */
    sealed interface Pasted {
        data class Code(val code: String) : Pasted

        enum class Problem : Pasted { EMPTY, UNREADABLE_ADDRESS, NO_CODE_IN_ADDRESS, NOT_A_CODE, UNDECODABLE }
    }

    private val LOOPBACK_HOSTS = setOf("localhost", "127.0.0.1", "::1")

    /**
     * Whether the provider sends the browser back to a loopback address, so the last page loads
     * only on the collector's own machine.
     */
    fun returnsToLoopback(address: String): Boolean =
        address.toHttpUrlOrNull()?.queryParameter("redirect_uri")?.toHttpUrlOrNull()?.host in LOOPBACK_HOSTS

    /** The code in what the person pasted: the last page's whole address, or the code by itself. */
    fun codeIn(input: String): Pasted {
        val text = input.trim()
        if (text.isEmpty()) return Pasted.Problem.EMPTY
        if (text.startsWith("http://", ignoreCase = true) || text.startsWith("https://", ignoreCase = true)) {
            val address = text.toHttpUrlOrNull() ?: return Pasted.Problem.UNREADABLE_ADDRESS
            return address.queryParameter("code")?.takeIf { it.isNotEmpty() }?.let(Pasted::Code) ?: Pasted.Problem.NO_CODE_IN_ADDRESS
        }
        if (text.any { it.isWhitespace() }) return Pasted.Problem.NOT_A_CODE
        if ('%' !in text) return Pasted.Code(text)
        // Outside a query a plus sign is itself.
        return runCatching { URLDecoder.decode(text.replace("+", "%2B"), "UTF-8") }.getOrNull()
            ?.let(Pasted::Code) ?: Pasted.Problem.UNDECODABLE
    }

    /** Whether the phone may open [address] in a browser. */
    fun isWebPage(address: String): Boolean = address.toHttpUrlOrNull() != null
}
