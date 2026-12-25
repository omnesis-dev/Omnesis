// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.res.Resources
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchHookDestination
import dev.omnesis.android.transport.dto.WatchHookResponse
import dev.omnesis.android.transport.dto.WatchHookTest
import dev.omnesis.android.transport.dto.WatchRouteTest
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.ui.common.stepUpRefusal
import dev.omnesis.android.ui.privacy.PrivacySubscriptionResolutionBus
import dev.omnesis.android.ui.privacy.watchApprovalErrorMessage
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the owner can do on a watch's page. */
enum class WatchAction {
    PAUSE, RESUME, RESTAMP, REMOVE, TEST_ROUTE, SAVE_HOOK, ROTATE_HOOK, TEST_HOOK, REMOVE_HOOK;

    /** Whether the page's Delivery screen says how this one went, rather than the page itself. */
    val aboutDelivery: Boolean get() = this >= TEST_ROUTE
}

/** How the last action went. */
sealed interface WatchActionResult {
    val action: WatchAction

    data class Done(override val action: WatchAction) : WatchActionResult
    data class RouteTested(val test: WatchRouteTest) : WatchActionResult {
        override val action get() = WatchAction.TEST_ROUTE
    }
    data class HookTested(val test: WatchHookTest, val hook: WatchHook) : WatchActionResult {
        override val action get() = WatchAction.TEST_HOOK
    }
    data class Failed(override val action: WatchAction, val error: Throwable) : WatchActionResult
}

data class WatchManageUi(
    val busy: WatchAction? = null,
    val result: WatchActionResult? = null,
    /** Null until read, and on a watch no connected app keeps. */
    val hook: WatchHookResponse? = null,
    val hookError: Throwable? = null,
    /** A signing secret the gateway answers once. Held until the owner closes it. */
    val secret: String? = null,
    /** The owner is choosing where firings go. */
    val editingHook: Boolean = false,
    /** The watch is gone; its page closes. */
    val removed: Boolean = false,
    /** The gateway lets the owner pause and resume (`watchOwnerPause`). */
    val canPause: Boolean = false,
    /**
     * The gateway takes a hook from the app (`ownerActions`). One that does not still removes a
     * hook, which asks for nothing.
     */
    val canEditHook: Boolean = false,
) {
    /**
     * Whether the owner can choose where firings go: among every destination, or, on a gateway that takes no hook from
     * the app, back to the app that asked. A task the agent proposed is answered on the watch's page instead.
     */
    val canChangeDestination: Boolean
        get() = hook != null && (canEditHook || hook.hook != null) && hook.hook?.awaitingOwner != true

    /** The secret is never printed. */
    override fun toString(): String = "WatchManageUi(busy=$busy, result=$result, removed=$removed)"
}

/**
 * Runs the owner's actions on one watch, one at a time, and keeps what the last one said. The page
 * reads the watch again after each; nothing here states a standing the gateway did not answer.
 */
@HiltViewModel
class WatchManageViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val session: SessionManager,
    private val changes: PrivacySubscriptionResolutionBus,
    private val stepUpBrowser: StepUpBrowser,
) : ViewModel() {
    private val watchId: String = checkNotNull(savedStateHandle["watchId"])
    private val state = MutableStateFlow(WatchManageUi())
    val ui: StateFlow<WatchManageUi> = combine(
        state,
        session.watchOwnerPauseAvailable,
        session.ownerActionsAvailable,
    ) { ui, canPause, canEditHook -> ui.copy(canPause = canPause, canEditHook = canEditHook) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, WatchManageUi())

    fun setPaused(paused: Boolean) = run(if (paused) WatchAction.PAUSE else WatchAction.RESUME) { action ->
        session.requireSession().watches.setPaused(watchId, paused)
        WatchActionResult.Done(action)
    }

    fun restamp() = run(WatchAction.RESTAMP) { action ->
        session.requireSession().watches.restamp(watchId)
        WatchActionResult.Done(action)
    }

    /** Remove the watch. One already gone is removed. */
    fun remove() = run(WatchAction.REMOVE) { action ->
        val client = session.requireSession().watches
        try {
            client.remove(watchId)
        } catch (missing: GatewayException.NotFound) {
            // A gateway without the route answers the same way as one without the watch.
            if (client.list().any { it.id == watchId }) throw missing
        }
        state.update { it.copy(removed = true) }
        WatchActionResult.Done(action)
    }

    fun testRoute() = run(WatchAction.TEST_ROUTE) {
        WatchActionResult.RouteTested(session.requireSession().watches.testRoute(watchId))
    }

    /* ── The watch's own hook ─────────────────────────────────────────────── */

    fun loadHook() {
        viewModelScope.launch {
            try {
                val hook = session.requireSession().watches.hook(watchId)
                state.update { it.copy(hook = hook, hookError = null) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: GatewayException.NotFound) {
                state.update { it.copy(hook = null, hookError = null) }
            } catch (error: Throwable) {
                state.update { it.copy(hookError = error) }
            }
        }
    }

    fun editHook(editing: Boolean) = state.update { ui ->
        if (ui.busy != null) ui else ui.copy(editingHook = editing, result = null)
    }

    fun saveHook(destination: WatchHookDestination) = run(WatchAction.SAVE_HOOK) { action ->
        val saved = session.requireSession().watches.saveHook(watchId, destination, stepUpBrowser::confirm)
        state.update { it.copy(secret = saved.secret, editingHook = false) }
        WatchActionResult.Done(action)
    }

    fun rotateHook() = run(WatchAction.ROTATE_HOOK) { action ->
        val saved = session.requireSession().watches.rotateHookSecret(watchId, stepUpBrowser::confirm)
        state.update { it.copy(secret = saved.secret) }
        WatchActionResult.Done(action)
    }

    fun testHook() {
        val hook = state.value.hook?.hook ?: return
        run(WatchAction.TEST_HOOK) {
            WatchActionResult.HookTested(session.requireSession().watches.testHook(watchId), hook)
        }
    }

    fun removeHook() {
        val hook = state.value.hook?.hook ?: return
        run(WatchAction.REMOVE_HOOK) { action ->
            session.requireSession().watches.removeTask(watchId, hook.id.takeIf { hook.awaitingOwner })
            state.update { it.copy(secret = null, editingHook = false) }
            WatchActionResult.Done(action)
        }
    }

    fun forgetSecret() = state.update { it.copy(secret = null) }

    private fun run(action: WatchAction, work: suspend (WatchAction) -> WatchActionResult) {
        if (state.value.busy != null) return
        state.update { it.copy(busy = action, result = null) }
        viewModelScope.launch {
            val result = try {
                work(action)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                // Closing the passkey page is the owner changing their mind, not a failure.
                val changedMind = (error as? GatewayStepUpException)?.reason == GatewayStepUpException.Reason.CANCELLED
                if (changedMind) null else WatchActionResult.Failed(action, error)
            }
            state.update { it.copy(busy = null, result = result) }
            // Read again whatever came of it: a lost answer does not say the gateway did nothing.
            changes.notifyChanged()
            if (action.aboutDelivery) loadHook()
        }
    }
}

/** What the last action did, in one line; null when the page itself shows it. */
internal fun Resources.watchActionResultLine(result: WatchActionResult?): WatchDeliveryLine? = when (result) {
    null -> null
    is WatchActionResult.RouteTested -> watchRouteTestLine(result.test)
    is WatchActionResult.HookTested -> watchHookTestLine(result.test, result.hook)
    is WatchActionResult.Failed ->
        WatchDeliveryLine(watchFailureText(result.error, getString(watchFailureFallback(result.action))), WatchCopyTone.BAD)
    is WatchActionResult.Done -> when (result.action) {
        WatchAction.RESTAMP -> R.string.watch_done_restamped
        WatchAction.ROTATE_HOOK -> R.string.watch_done_rotated
        WatchAction.REMOVE_HOOK -> R.string.watch_done_hook_removed
        else -> null
    }?.let { WatchDeliveryLine(getString(it), WatchCopyTone.GOOD) }
}

private fun watchFailureFallback(action: WatchAction): Int = when (action) {
    WatchAction.PAUSE -> R.string.watch_failed_pause
    WatchAction.RESUME -> R.string.watch_failed_resume
    WatchAction.RESTAMP -> R.string.watch_failed_resume
    WatchAction.REMOVE -> R.string.watch_failed_remove
    WatchAction.TEST_ROUTE, WatchAction.TEST_HOOK -> R.string.watch_failed_test
    WatchAction.SAVE_HOOK -> R.string.watch_failed_hook_save
    WatchAction.ROTATE_HOOK -> R.string.watch_failed_hook_rotate
    WatchAction.REMOVE_HOOK -> R.string.watch_failed_hook_remove
}

/**
 * What a watch action that did not go through says. The gateway's own sentence wins, because it
 * names what to do; a 404 is a watch that is gone or a gateway without the route, and nothing on
 * the wire tells the two apart.
 */
internal fun Resources.watchFailureText(error: Throwable, fallback: String): String {
    if (error is GatewayStepUpException || stepUpRefusal(error) != null) {
        return watchApprovalErrorMessage(error) ?: fallback
    }
    return when (error) {
        is GatewayException.NotFound -> getString(R.string.watch_action_not_found)
        is GatewayException.Forbidden -> getString(R.string.access_refused_by_older_gateway)
        is GatewayException.ServerError ->
            (error.userMessage ?: error.body)?.takeIf { it.isNotBlank() && !it.trimStart().startsWith("<") } ?: fallback
        else -> fallback
    }
}
