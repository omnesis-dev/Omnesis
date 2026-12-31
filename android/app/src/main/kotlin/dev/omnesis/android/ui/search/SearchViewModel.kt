// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.SearchResponse
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.ui.common.classifyGatewayError
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class SearchViewModel @Inject constructor(
    private val session: SessionManager,
    val catalog: SourceCatalog,
    private val launchBus: SearchLaunchBus,
) : ViewModel() {

    sealed interface Status {
        data object Idle : Status
        data object Loading : Status

        /**
         * A completed search. [items] + [tookMs] are the at-a-glance summary; [response]
         * carries the full payload (stages/timing/debug) so the pipeline footer can render.
         * [response] is nullable so lightweight previews can build a results state from items
         * alone.
         */
        data class Results(
            val items: List<SearchResultItem>,
            val tookMs: Double?,
            val response: SearchResponse? = null,
            /**
             * A re-run of this same query is in flight and the results below are the previous
             * ones. Only a re-run keeps them: a *new* query's old results answer a different
             * question, so that still clears to [Loading].
             */
            val refreshing: Boolean = false,
            /** How to ask for more; null for results that are all there is. */
            val paging: SearchPaging? = null,
        ) : Status

        data class Failed(val message: String) : Status
    }

    data class State(
        val query: String = "",
        val status: Status = Status.Idle,
        val hasSearched: Boolean = false,
        val lastQuery: String = "",
        /** The search of [lastQuery] asked for matching pictures only. */
        val imagesOnly: Boolean = false,
    )

    private val _state = MutableStateFlow(State())
    val state = _state.asStateFlow()
    private val resultFence = SearchResultFence()

    init {
        viewModelScope.launch {
            launchBus.request.filterNotNull().collect { request ->
                onQueryChange(request.query)
                search()
                launchBus.consume(request)
            }
        }
    }

    fun onQueryChange(v: String) {
        if (_state.value.query != v) resultFence.invalidate()
        _state.update { searchStateAfterQueryEdit(it, v) }
    }

    fun onClear() {
        resultFence.invalidate()
        _state.update {
            it.copy(query = "", status = Status.Idle, hasSearched = false, lastQuery = "", imagesOnly = false)
        }
    }

    /**
     * Adds or removes a source type's filter. With other words in the query the search runs again;
     * a filter alone waits for the words it narrows.
     */
    fun toggleSource(type: String) {
        val query = SourceFilterQuery.toggling(type, _state.value.query)
        when {
            query.isBlank() -> onClear()
            _state.value.query.isBlank() -> onQueryChange(query)
            else -> {
                onQueryChange(query)
                search(_state.value.imagesOnly)
            }
        }
    }

    /** Runs the current query again with one more filter. */
    fun narrow(key: String, value: String) {
        onQueryChange(narrowedQuery(_state.value.query, key, value))
        search(_state.value.imagesOnly)
    }

    /** Runs the search on screen again, for its matching pictures only or for everything. */
    fun showImagesOnly(imagesOnly: Boolean) {
        onQueryChange(_state.value.lastQuery)
        search(imagesOnly)
    }

    /** Runs the query as typed. Other words start again from every kind of result. */
    fun search() = search(_state.value.keepsImagesOnly())

    private fun search(matchingImagesOnly: Boolean) {
        // The way back to everything is on screen only while Image Understanding is on.
        val imagesOnly = matchingImagesOnly && session.lab.value.imageUnderstanding
        val s = _state.value
        val trimmed = s.query.trim()
        if (trimmed.isBlank()) return
        val previous = s.status
        val isRerun = previous is Status.Results && trimmed == s.lastQuery && imagesOnly == s.imagesOnly
        val generation = resultFence.begin()
        val limit = if (imagesOnly) MOST_IMAGE_MATCHES else SearchPaging.PAGE
        _state.update {
            it.copy(
                status = if (isRerun) {
                    (previous as Status.Results).copy(refreshing = true)
                } else {
                    Status.Loading
                },
                hasSearched = true,
                lastQuery = trimmed,
                imagesOnly = imagesOnly,
            )
        }
        viewModelScope.launch {
            runCatching {
                session.requireSession().search.search(
                    text = trimmed,
                    limit = limit,
                    verbose = true,
                    graphContext = true,
                    imagesOnly = imagesOnly,
                )
            }.fold(
                onSuccess = { resp ->
                    if (!resultFence.isCurrent(generation)) return@fold
                    val paging = SearchPaging(generation, trimmed, imagesOnly, complete = resp.results.size < limit)
                    _state.update {
                        it.copy(status = Status.Results(resp.results, resp.timing?.totalMs, resp, paging = paging))
                    }
                },
                onFailure = { e ->
                    if (!resultFence.isCurrent(generation)) return@fold
                    _state.update { it.copy(status = Status.Failed(classifyGatewayError(e))) }
                },
            )
        }
    }

    /** Asks for more of the results on screen, whatever the search field says by now. */
    fun loadMore() {
        val shown = _state.value.status as? Status.Results ?: return
        val asking = shown.askingForMore() ?: return
        val paging = asking.paging ?: return
        val limit = shown.items.size + SearchPaging.PAGE
        _state.update { state -> state.updatingResults(paging.round) { asking } }
        viewModelScope.launch {
            runCatching {
                session.requireSession().search.search(
                    text = paging.text,
                    limit = limit,
                    verbose = true,
                    graphContext = true,
                    imagesOnly = paging.imagesOnly,
                )
            }.fold(
                onSuccess = { resp ->
                    _state.update { state -> state.updatingResults(paging.round) { it.adding(resp.results, limit) } }
                },
                onFailure = {
                    _state.update { state ->
                        state.updatingResults(paging.round) { it.copy(paging = paging.copy(more = SearchPaging.More.Failed)) }
                    }
                },
            )
        }
    }
}

/** The most pictures one search can match. */
private const val MOST_IMAGE_MATCHES = 50

/** The part of a result list read at a glance. */
private const val TOP_RESULTS = 10

internal fun SearchViewModel.State.keepsImagesOnly(): Boolean = imagesOnly && query.trim() == lastQuery

/** The number of matching pictures to offer, or null when the top of the results already shows them all. */
internal fun picturesToOffer(response: SearchResponse?): Int? {
    val matches = response?.imageMatches ?: return null
    val shown = response.results.take(TOP_RESULTS).count { it.imageMatch }
    return matches.takeIf { it > shown }
}

/** Whether nothing was found because the gateway does not know which person `me` is. */
internal fun ownerUnknown(response: SearchResponse?): Boolean = response?.notices.orEmpty().any {
    it.filter == "person" && it.level == "error" && it.token.orEmpty().endsWith(":me", ignoreCase = true)
}

/** Keeps late responses from an older manual/App Actions query from replacing newer results. */
internal class SearchResultFence {
    private var generation = 0L

    fun begin(): Long = ++generation
    fun invalidate() {
        generation++
    }
    fun isCurrent(candidate: Long): Boolean = candidate == generation
}

internal fun searchStateAfterQueryEdit(
    state: SearchViewModel.State,
    query: String,
): SearchViewModel.State = if (state.status is SearchViewModel.Status.Loading && state.query != query) {
    state.copy(query = query, status = SearchViewModel.Status.Idle, hasSearched = false)
} else {
    state.copy(query = query)
}
