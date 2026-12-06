// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.transport.http.GatewayStepUp
import dev.omnesis.android.transport.http.GatewayStepUpException
import kotlinx.coroutines.CompletableDeferred
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Shows the gateway's own step-up page in the browser and waits for it to send the owner back
 * (`omnesis-step-up://done?ceremony=…`, routed here by MainActivity). The passkey is asked for on
 * the gateway's page, never in the app, so the app only ever learns that the page finished.
 *
 * Coming back to the app without that address — the owner closed the page or switched back — is
 * a cancellation: MainActivity reports leaving and returning, and a return that is not the page's
 * own ends the wait as [GatewayStepUpException.Reason.CANCELLED].
 */
@Singleton
class StepUpBrowser internal constructor(private val open: (Uri) -> Boolean) {
    @Inject constructor(@ApplicationContext context: Context) : this({ uri ->
        try {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, uri)
                    .addCategory(Intent.CATEGORY_BROWSABLE)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    })

    private var pending: CompletableDeferred<String>? = null
    private var left = false

    /** A [dev.omnesis.android.transport.http.StepUpConfirm]: show [page], return the address it sent back. */
    suspend fun confirm(page: String, callbackScheme: String): String {
        val wait = CompletableDeferred<String>()
        synchronized(this) {
            pending?.completeExceptionally(GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED))
            pending = wait
            left = false
        }
        if (!open(Uri.parse(page))) {
            finish(wait) { it.completeExceptionally(GatewayStepUpException(GatewayStepUpException.Reason.UNEXPECTED)) }
        }
        try {
            return wait.await()
        } finally {
            synchronized(this) { if (pending === wait) pending = null }
        }
    }

    /** The page's return address reached the app. Anything else, or nothing waiting, is ignored. */
    fun returned(address: String): Boolean {
        if (GatewayStepUp.ceremony(address) == null) return false
        val wait = synchronized(this) { pending } ?: return false
        finish(wait) { it.complete(address) }
        return true
    }

    /** The app left the foreground; while a page is showing, that is the page being opened. */
    fun hostPaused() {
        synchronized(this) { if (pending != null) left = true }
    }

    /** The app is back. Without the page's own return first, the owner closed or left the page. */
    fun hostResumed() {
        val wait = synchronized(this) { pending?.takeIf { left } } ?: return
        finish(wait) { it.completeExceptionally(GatewayStepUpException(GatewayStepUpException.Reason.CANCELLED)) }
    }

    private fun finish(wait: CompletableDeferred<String>, settle: (CompletableDeferred<String>) -> Unit) {
        synchronized(this) {
            if (pending !== wait) return
            pending = null
            left = false
        }
        settle(wait)
    }
}
