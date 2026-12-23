// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.excludeWebDomain
import dev.omnesis.android.transport.client.includeWebDomain
import dev.omnesis.android.transport.client.pauseWebCapture
import dev.omnesis.android.transport.client.resumeWebCapture
import dev.omnesis.android.transport.client.setWebScreenshots
import dev.omnesis.android.transport.client.webCapturePolicy
import dev.omnesis.android.transport.dto.ExcludeDomainResult
import dev.omnesis.android.transport.dto.WebCapturePolicy
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.gatewayActionError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

/** What the gateway lets every paired browser capture, and what the last change left to say. */
data class WebCaptureUi(
    val policy: WebCapturePolicy,
    /** The whole source is paused, so no browser captures whatever the policy says. */
    val sourcePaused: Boolean = false,
    val busy: Boolean = false,
    val note: WebCaptureNote? = null,
    val error: String? = null,
)

sealed interface WebCaptureNote {
    /** [purged] counts the captured pages deleted with the exclusion; null when none were asked for. */
    data class Excluded(val domain: String, val purged: Int?) : WebCaptureNote

    data class Included(val domain: String) : WebCaptureNote
}

/** What the page-capture screen needs from the paired gateway. */
interface WebCaptureGateway {
    suspend fun policy(): WebCapturePolicy
    suspend fun sourcePaused(sourceId: String): Boolean
    suspend fun pause(until: Long?): WebCapturePolicy
    suspend fun resume(): WebCapturePolicy
    suspend fun exclude(domain: String, purge: Boolean): ExcludeDomainResult
    suspend fun include(domain: String): WebCapturePolicy
    suspend fun setScreenshots(enabled: Boolean): WebCapturePolicy
}

class SessionWebCaptureGateway @Inject constructor(private val session: SessionManager) : WebCaptureGateway {
    private val admin get() = session.requireSession().admin

    override suspend fun policy() = admin.webCapturePolicy()
    override suspend fun sourcePaused(sourceId: String) =
        admin.sourcesAndInternal().first.firstOrNull { it.id == sourceId }?.enabled == false
    override suspend fun pause(until: Long?) = admin.pauseWebCapture(until)
    override suspend fun resume() = admin.resumeWebCapture()
    override suspend fun exclude(domain: String, purge: Boolean) = admin.excludeWebDomain(domain, purge)
    override suspend fun include(domain: String) = admin.includeWebDomain(domain)
    override suspend fun setScreenshots(enabled: Boolean) = admin.setWebScreenshots(enabled)
}

/** The page-capture settings the gateway holds for all its paired browsers. Each change is sent at once. */
class WebCaptureEditor(
    private val sourceId: String,
    private val gateway: WebCaptureGateway,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val _state = MutableStateFlow<Loadable<WebCaptureUi>>(Loadable.Loading)
    val state = _state.asStateFlow()

    suspend fun load() {
        _state.value = Loadable.Loading
        _state.value = attempt { WebCaptureUi(gateway.policy(), gateway.sourcePaused(sourceId)) }
            .fold({ Loadable.Content(it) }, { Loadable.Error(it) })
    }

    /** Pause for [millis] from now, or until resumed when null. */
    suspend fun pause(millis: Long?) = change { gateway.pause(millis?.let { now() + it }) to null }

    suspend fun resume() = change { gateway.resume() to null }

    suspend fun exclude(domain: String, purge: Boolean) = change {
        val result = gateway.exclude(domain, purge)
        result.policy to WebCaptureNote.Excluded(domain, result.purged.takeIf { purge })
    }

    suspend fun include(domain: String) = change { gateway.include(domain) to WebCaptureNote.Included(domain) }

    suspend fun setScreenshots(enabled: Boolean) = change { gateway.setScreenshots(enabled) to null }

    /** Returns whether the gateway took the change; the shown policy is always the gateway's. */
    private suspend fun change(send: suspend () -> Pair<WebCapturePolicy, WebCaptureNote?>): Boolean {
        val before = (_state.value as? Loadable.Content)?.value ?: return false
        if (before.busy) return false
        _state.value = Loadable.Content(before.copy(busy = true, note = null, error = null))
        return attempt(send).fold(
            onSuccess = { (policy, note) ->
                _state.value = Loadable.Content(before.copy(policy = policy, note = note, error = null))
                true
            },
            onFailure = {
                _state.value = Loadable.Content(before.copy(note = null, error = gatewayActionError(it)))
                false
            },
        )
    }

    private suspend fun <T> attempt(block: suspend () -> T): Result<T> = try {
        Result.success(block())
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        Result.failure(error)
    }
}

@HiltViewModel
class WebCaptureViewModel @Inject constructor(
    gateway: SessionWebCaptureGateway,
    saved: SavedStateHandle,
) : ViewModel() {
    private val editor = WebCaptureEditor(checkNotNull(saved["id"]) { "missing source id" }, gateway)
    val state = editor.state

    init { load() }

    fun load() = launch { editor.load() }
    fun pause(millis: Long?) = launch { editor.pause(millis) }
    fun resume() = launch { editor.resume() }
    fun exclude(domain: String, purge: Boolean) = launch { editor.exclude(domain, purge) }
    fun include(domain: String) = launch { editor.include(domain) }
    fun setScreenshots(enabled: Boolean) = launch { editor.setScreenshots(enabled) }

    private fun launch(block: suspend () -> Unit) {
        viewModelScope.launch { block() }
    }
}
