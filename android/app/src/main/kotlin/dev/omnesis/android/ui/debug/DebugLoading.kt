// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.client.DebugClient
import dev.omnesis.android.transport.client.SearchClient
import dev.omnesis.android.transport.client.TasksClient
import dev.omnesis.android.transport.client.debug
import dev.omnesis.android.transport.dto.debug.BrainPage
import dev.omnesis.android.ui.common.appendUnique
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The paired gateway's clients, as the Debug screens use them. */
class GatewayClients(val admin: AdminClient, val search: SearchClient, val tasks: TasksClient) {
    val debug: DebugClient = admin.debug
}

/** How the Debug screens reach the gateway. */
interface DebugGateway {
    /** The gateway lets this phone take the owner's decisions. */
    val ownerActions: StateFlow<Boolean>

    /** Runs [block] against the current pairing, and drops the answer if the pairing changed meanwhile. */
    suspend fun <T> call(block: suspend GatewayClients.() -> T): T
}

internal class SessionDebugGateway(private val sessions: SessionManager) : DebugGateway {
    override val ownerActions: StateFlow<Boolean> = sessions.ownerActionsAvailable

    override suspend fun <T> call(block: suspend GatewayClients.() -> T): T {
        val current = sessions.session ?: throw GatewayException.Unauthorized()
        val answer = GatewayClients(current.admin, current.search, current.tasks).block()
        if (sessions.session !== current) throw CancellationException("the pairing changed")
        return answer
    }
}

/**
 * One value read from the gateway. A refresh that fails keeps the last value and marks it
 * [stale]; a first read that finds no such route is [unsupported], which is how a gateway from
 * before a feature, or with it switched off, answers.
 */
data class DebugLoad<out T>(
    val value: T? = null,
    val loading: Boolean = false,
    val error: Throwable? = null,
) {
    val stale: Boolean get() = value != null && error != null
    val unsupported: Boolean get() = value == null && error is GatewayException.NotFound
}

/**
 * Reads and re-reads one [DebugLoad]. When loads overlap the newest one answers, so a read begun
 * under a filter that has since changed never lands under the new one.
 */
class DebugLoader<T>(private val fetch: suspend () -> T) {
    private val _state = MutableStateFlow(DebugLoad<T>())
    val state: StateFlow<DebugLoad<T>> = _state.asStateFlow()
    private var newest = 0

    /** With [clear], the value shown no longer answers the question asked, so it goes at once. */
    suspend fun load(clear: Boolean = false) {
        val mine = ++newest
        _state.update { if (clear) DebugLoad(loading = true) else it.copy(loading = true) }
        try {
            val value = fetch()
            if (mine == newest) _state.value = DebugLoad(value)
        } catch (e: CancellationException) {
            if (mine == newest) _state.update { it.copy(loading = false) }
            throw e
        } catch (e: Exception) {
            if (mine == newest) _state.update { it.copy(loading = false, error = e) }
        }
    }
}

/** A screen over one value: it reads when asked to, or when its screen polls. */
abstract class DebugValueViewModel<T>(fetch: suspend () -> T) : ViewModel() {
    private val loader = DebugLoader(fetch)
    val state: StateFlow<DebugLoad<T>> = loader.state

    suspend fun poll() = loader.load()

    fun refresh() {
        viewModelScope.launch { poll() }
    }
}

/** What became of the owner's last action: still running, or why it did not happen. */
data class DebugAction(val running: Boolean = false, val error: Throwable? = null)

/** Runs one owner action at a time and keeps its outcome. */
class DebugActions(private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(DebugAction())
    val state: StateFlow<DebugAction> = _state.asStateFlow()

    fun run(action: suspend () -> Unit) {
        if (_state.value.running) return
        _state.value = DebugAction(running = true)
        scope.launch {
            _state.value = try {
                action()
                DebugAction()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                DebugAction(error = e)
            }
        }
    }
}

/** A cursor-paged list, read a page at a time. */
data class DebugList<T>(
    val items: List<T> = emptyList(),
    val first: DebugLoad<Unit> = DebugLoad(),
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    val moreError: Boolean = false,
)

/**
 * Pages through a [DebugList]. [reload] starts over, cancelling whatever was in flight, so a
 * page of the previous filter never lands under the new one.
 */
class DebugPager<T>(
    private val scope: CoroutineScope,
    private val key: (T) -> Any,
    private val fetch: suspend (cursor: String?) -> BrainPage<T>,
) {
    private val _state = MutableStateFlow(DebugList<T>())
    val state: StateFlow<DebugList<T>> = _state.asStateFlow()
    private var job: Job? = null

    /** Reads the first page again. With [clear], the list shown no longer answers the question asked. */
    fun reload(clear: Boolean = false) {
        job?.cancel()
        _state.update {
            if (clear) DebugList(first = DebugLoad(loading = true))
            else it.copy(first = it.first.copy(loading = true), loadingMore = false)
        }
        job = scope.launch {
            try {
                val page = fetch(null)
                _state.value = DebugList(page.items, DebugLoad(Unit), page.nextCursor)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(first = it.first.copy(loading = false, error = e)) }
            }
        }
    }

    fun loadMore() {
        val current = _state.value
        val cursor = current.nextCursor ?: return
        if (current.loadingMore || current.first.loading) return
        _state.update { it.copy(loadingMore = true, moreError = false) }
        job = scope.launch {
            try {
                val page = fetch(cursor)
                _state.update {
                    val items = appendUnique(it.items, page.items, key)
                    // A page that repeats what is shown would otherwise be offered forever.
                    val next = page.nextCursor?.takeIf { next -> next != cursor && items.size > it.items.size }
                    it.copy(items = items, nextCursor = next, loadingMore = false)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(loadingMore = false, moreError = true) }
            }
        }
    }
}
