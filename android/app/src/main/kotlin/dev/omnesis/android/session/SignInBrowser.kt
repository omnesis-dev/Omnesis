// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.CustomTabsServiceConnection
import androidx.browser.customtabs.CustomTabsSession
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.MainActivity
import dev.omnesis.android.R
import dev.omnesis.android.transport.sourcesetup.CatchPlan
import dev.omnesis.android.transport.sourcesetup.SignInCatcher
import dev.omnesis.android.transport.sourcesetup.SignInReturn
import dev.omnesis.android.transport.sourcesetup.SignInReturns
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import javax.inject.Inject
import javax.inject.Singleton

/** The browser a provider's sign-in happens in. */
interface SignInBrowser {
    /**
     * One sign-in's time in the browser, until [SignInVisit.close]. [onAppAddress] hears every
     * address the sign-in page opens this app with; whether it belongs to this sign-in is the
     * caller's to check.
     */
    fun visit(onAppAddress: (String) -> Unit): SignInVisit
}

interface SignInVisit : AutoCloseable {
    /** Wakes the browser, for a page that is about to be offered. */
    fun prepare()

    /** Listens for the sign-in's redirect; null when its address is taken on this phone. */
    fun listen(plan: CatchPlan, onReturn: (SignInReturn) -> Unit): AutoCloseable?

    /** Shows [address], over the screen of [from]. */
    suspend fun open(from: Context, address: String)

    /** Brings the app to the front, which takes the browser away. */
    fun comeBack()
}

/**
 * Shows sign-ins in a Custom Tab of the person's own browser, which has their accounts signed in,
 * or in the browser itself when it has no Custom Tabs.
 *
 * The tab stands in this app's task with the app's own screen stopped behind it. Android soon
 * freezes such a process, and a frozen one can neither answer the redirect nor hear from the gateway
 * that the sign-in ended there, so the browser is given [SignInKeepAliveService] to stay bound to
 * for as long as the tab is in front.
 */
@Singleton
class PhoneSignInBrowser @Inject constructor(@ApplicationContext private val app: Context) : SignInBrowser {
    private var current: Visit? = null

    override fun visit(onAppAddress: (String) -> Unit): SignInVisit = Visit(onAppAddress).also { current = it }

    /** The sign-in page opened this app with [address]. */
    fun returned(address: String) {
        current?.onAppAddress?.invoke(address)
    }

    private inner class Visit(val onAppAddress: (String) -> Unit) : SignInVisit {
        private var connection: Connection? = null

        override fun prepare() {
            if (connection != null) return
            val browser = CustomTabsClient.getPackageName(app, null) ?: return
            val next = Connection(browser)
            // Android freezes a browser that is not in use, and one bound to without this app's
            // priority stays frozen and never answers. A refused binding has to be released all the same.
            if (CustomTabsClient.bindCustomTabsServicePreservePriority(app, browser, next)) connection = next else app.unbindService(next)
        }

        override fun listen(plan: CatchPlan, onReturn: (SignInReturn) -> Unit): AutoCloseable? {
            fun page(title: Int, text: Int) = SignInCatcher.Page(app.getString(title), app.getString(text))
            val pages = SignInCatcher.Pages(
                done = page(R.string.sign_in_page_done_title, R.string.sign_in_page_done),
                refused = page(R.string.sign_in_page_refused_title, R.string.sign_in_page_refused),
            )
            return SignInCatcher.listen(plan, pages, onReturn)
        }

        override suspend fun open(from: Context, address: String) {
            prepare()
            val uri = Uri.parse(address)
            try {
                val tabs = connection
                if (tabs == null) {
                    from.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
                    return
                }
                val session = withTimeoutOrNull(CONNECT_TIMEOUT_MS) { tabs.session.await() }
                CustomTabsIntent.Builder(session).setShareState(CustomTabsIntent.SHARE_STATE_OFF).build().run {
                    intent.setPackage(tabs.browser)
                    intent.putExtra(EXTRA_KEEP_ALIVE, Intent(app, SignInKeepAliveService::class.java))
                    launchUrl(from, uri)
                }
            } catch (_: ActivityNotFoundException) {
                // No browser at all; the page can still be opened on another device.
            }
        }

        override fun comeBack() {
            // The app's one activity: showing it again clears the tab above it.
            app.startActivity(
                Intent(app, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        }

        override fun close() {
            if (current === this) current = null
            connection?.let(app::unbindService)
            connection = null
        }
    }

    private inner class Connection(val browser: String) : CustomTabsServiceConnection() {
        /** Null when the browser would not open one. */
        val session = CompletableDeferred<CustomTabsSession?>()

        override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
            client.warmup(0)
            session.complete(client.newSession(null))
        }

        override fun onServiceDisconnected(name: ComponentName) = Unit
    }

    companion object {
        /** Names a service of the app that the browser binds to while its tab is in front. */
        private const val EXTRA_KEEP_ALIVE = "android.support.customtabs.extra.KEEP_ALIVE"
        private const val CONNECT_TIMEOUT_MS = 2_000L

        /** Whether [address] is one the sign-in page opens this app with. */
        fun isAppAddress(address: String): Boolean = address.startsWith("${SignInReturns.APP_ADDRESS}?")
    }
}
