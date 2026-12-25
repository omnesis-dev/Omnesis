// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URLEncoder

/** Where to listen for one sign-in, and what must arrive there. */
data class CatchPlan(
    /** The host the redirect names, as the browser will write it in `Host`. */
    val host: String,
    val port: Int,
    val path: String,
    /** The value the provider hands back, which ties the redirect to this sign-in. */
    val state: String,
)

/** What a provider sent the browser back with. */
sealed interface SignInReturn {
    /** The one-time code, which is a credential while it lasts. */
    class Code(val code: String, val scope: String? = null) : SignInReturn

    /** The provider refused; [denied] when the person declined. */
    data class Refused(val denied: Boolean) : SignInReturn
}

/**
 * The rules that bring a sign-in back from the browser it happened in. The gateway's portal, the
 * desktop applications and the phone apps all follow them (`packages/core/src/sign-in-return.ts`),
 * and `wire-fixtures/sign-in-return.json` holds each implementation to the same answers.
 */
object SignInReturns {
    /** The address the sign-in page opens to hand a sign-in to this app. */
    const val APP_ADDRESS = "omnesis://sign-in"

    private const val TO_APP = "app"
    private const val MAX_CODE = 8_192
    private const val MAX_SCOPE = 4_096
    private const val FIRST_FREE_PORT = 1_024
    private val LOOPBACK = setOf("localhost", "127.0.0.1", "[::1]")

    /**
     * Where the redirect of the sign-in at [authorizationUrl] can be caught on the device that
     * opens it, or null when it cannot: the redirect goes elsewhere, nothing ties it to this
     * sign-in, or the sign-in page is itself served by the collector's own computer.
     */
    fun catchPlan(authorizationUrl: String): CatchPlan? {
        val page = authorizationUrl.toHttpUrlOrNull()?.takeIf { it.hostname !in LOOPBACK } ?: return null
        val state = page.only("state") ?: return null
        val redirect = page.only("redirect_uri")?.toHttpUrlOrNull() ?: return null
        if (redirect.scheme != "http" || redirect.hostname !in LOOPBACK || redirect.hasCredentials) return null
        if (redirect.port < FIRST_FREE_PORT) return null
        return CatchPlan(redirect.hostname, redirect.port, redirect.encodedPath, state)
    }

    /**
     * Reads one request that reached the listener of [plan]; null when it is not this sign-in's
     * redirect. [host] is the request's `Host`, which has to name the redirect's own address: that
     * stops a website whose name resolves to this device from talking to the listener.
     */
    fun read(plan: CatchPlan, method: String, host: String?, target: String): SignInReturn? {
        val own = "${plan.host}:${plan.port}"
        if (method != "GET" || !target.startsWith("/") || !host.equals(own, ignoreCase = true)) return null
        val url = "http://$own$target".toHttpUrlOrNull() ?: return null
        return if (url.encodedPath == plan.path) read(url, plan.state) else null
    }

    /**
     * Reads the address the sign-in page opened this app with; null unless it carries the state of
     * the sign-in at [authorizationUrl].
     */
    fun readAppAddress(authorizationUrl: String, address: String): SignInReturn? {
        val query = address.removePrefix("$APP_ADDRESS?").takeIf { it != address } ?: return null
        val state = authorizationUrl.toHttpUrlOrNull()?.only("state") ?: return null
        return "http://localhost/?$query".toHttpUrlOrNull()?.let { read(it, state) }
    }

    private fun read(url: HttpUrl, state: String): SignInReturn? {
        if (url.only("state") != state) return null
        url.only("error")?.let { return SignInReturn.Refused(denied = it == "access_denied") }
        val code = url.only("code")?.takeIf { it.length <= MAX_CODE } ?: return null
        return SignInReturn.Code(code, url.only("scope")?.takeIf { it.length <= MAX_SCOPE })
    }

    /**
     * The page to open for a sign-in that comes back through [signInPage], or null when that
     * address cannot be such a page. [returnTo] is the origin of the gateway, or this app. What the
     * page needs travels after `#`, which browsers never send to a server.
     */
    fun signInPageStart(signInPage: String, authorizationUrl: String, returnTo: String = TO_APP): String? {
        val page = signInPage.trim().toHttpUrlOrNull()
            ?.takeIf { it.isSafe && !it.hasCredentials && it.query.isNullOrEmpty() && it.fragment.isNullOrEmpty() }
            ?.takeIf { it.encodedPath.endsWith("/return") } ?: return null
        val isKnown = returnTo == TO_APP || returnTo.toHttpUrlOrNull()?.takeIf { it.isSafe }?.origin == returnTo
        if (!isKnown) return null
        return "${page.resolve("start")}#to=${encoded(returnTo)}&next=${encoded(authorizationUrl)}"
    }

    private fun encoded(value: String): String = URLEncoder.encode(value, "UTF-8")

    /** The one value of [name], or null when it is absent, empty or repeated. */
    private fun HttpUrl.only(name: String): String? = queryParameterValues(name).singleOrNull()?.ifEmpty { null }

    private val HttpUrl.hasCredentials get() = username.isNotEmpty() || password.isNotEmpty()

    /** The host as an address writes it, with the brackets of an IPv6 one. */
    private val HttpUrl.hostname get() = if (':' in host) "[$host]" else host

    private val HttpUrl.origin get() = resolve("/").toString().removeSuffix("/")

    /** Https, or http that stays on this device. */
    private val HttpUrl.isSafe get() = isHttps || hostname in LOOPBACK
}
