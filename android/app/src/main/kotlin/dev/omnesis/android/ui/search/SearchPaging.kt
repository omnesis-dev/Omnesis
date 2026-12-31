// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import dev.omnesis.android.transport.dto.SearchResultItem

/** How to ask for more of the results of one search. */
data class SearchPaging(
    /** Tells this search from the ones before and after it. */
    val round: Long,
    /** The whole request, so more of the same results can be asked for. */
    val text: String,
    val imagesOnly: Boolean = false,
    /** The gateway had no more than it returned. */
    val complete: Boolean = false,
    val more: More = More.Idle,
) {
    enum class More { Idle, Loading, Failed }

    companion object {
        const val PAGE = 30

        /** The longest list a search is asked for. */
        const val MOST = 210
    }
}

/** These results while more are asked for, or null when there is nothing to ask. */
internal fun SearchViewModel.Status.Results.askingForMore(): SearchViewModel.Status.Results? = paging
    ?.takeUnless { refreshing || it.complete || it.more == SearchPaging.More.Loading }
    ?.let { copy(paging = it.copy(more = SearchPaging.More.Loading)) }

/**
 * These results with those only the longer [answer] to a request for [limit] has. The gateway ranks a
 * longer list each time; what is already on the page keeps its place.
 */
internal fun SearchViewModel.Status.Results.adding(answer: List<SearchResultItem>, limit: Int): SearchViewModel.Status.Results {
    val known = items.mapTo(mutableSetOf()) { it.documentId }
    val added = answer.filter { it.documentId !in known }
    return copy(
        items = items + added,
        paging = paging?.copy(
            complete = added.isEmpty() || answer.size < limit || limit >= SearchPaging.MOST,
            more = SearchPaging.More.Idle,
        ),
    )
}

/** Changes the results of search [round], unless another search has replaced them. */
internal fun SearchViewModel.State.updatingResults(
    round: Long,
    change: (SearchViewModel.Status.Results) -> SearchViewModel.Status.Results,
): SearchViewModel.State {
    val results = status as? SearchViewModel.Status.Results
    return if (results?.paging?.round == round) copy(status = change(results)) else this
}
