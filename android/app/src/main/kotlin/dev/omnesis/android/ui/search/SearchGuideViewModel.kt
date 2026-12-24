// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.DocumentPeople
import dev.omnesis.android.transport.dto.IndexerReadiness
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.StatusSnapshot
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

internal interface SearchGuideGateway {
    suspend fun indexer(): IndexerReadiness?
    suspend fun sources(): List<SourceRecord>
    suspend fun status(): StatusSnapshot
    suspend fun people(): List<PersonSummary>
    suspend fun person(id: String): PersonDetail
    suspend fun loadCatalog(catalog: SourceCatalog)
    suspend fun documentPeople(ids: List<String>): Map<String, DocumentPeople>
}

private class SessionSearchGuideGateway(private val session: SessionManager) : SearchGuideGateway {
    override suspend fun indexer() = session.requireSession().search.readiness().indexer
    override suspend fun sources() = session.requireSession().admin.sources()
    override suspend fun status() = session.requireSession().gateway.status()
    override suspend fun people() = session.requireSession().search.people(limit = 5)
    override suspend fun person(id: String) = session.requireSession().search.person(id)
    override suspend fun loadCatalog(catalog: SourceCatalog) {
        catalog.ensureLoaded(session.requireSession().admin)
    }
    override suspend fun documentPeople(ids: List<String>) = session.requireSession().search.documentPeople(ids)
}

data class SearchGuideState(
    val indexer: IndexerReadiness? = null,
    val chips: List<SearchSourceChip> = emptyList(),
    val anchors: SearchAnchors = SearchAnchors(),
    /** The people on each result, by document id. */
    val people: Map<String, DocumentPeople> = emptyMap(),
)

/**
 * What surrounds a search: the source chips, the examples in the help, whether semantic search
 * is up, and who is on each result. Each part stands on its own and is simply absent when the gateway does
 * not serve it or this phone may not read it; none of them can fail a search.
 */
@HiltViewModel
class SearchGuideViewModel internal constructor(
    private val gateway: SearchGuideGateway,
    private val catalog: SourceCatalog,
) : ViewModel() {
    @Inject constructor(session: SessionManager, catalog: SourceCatalog) :
        this(SessionSearchGuideGateway(session), catalog)

    private val mutableState = MutableStateFlow(SearchGuideState())
    val state = mutableState.asStateFlow()

    init {
        viewModelScope.launch { load() }
    }

    private suspend fun load() = coroutineScope {
        val sources = async { attempt { gateway.sources() } }
        val status = async { attempt { gateway.status() } }
        val person = async {
            attempt { gateway.people().firstOrNull { !it.isSelf }?.let { gateway.person(it.id) } }
        }
        attempt { gateway.loadCatalog(catalog) }
        val registered = sources.await().orEmpty().filterNot { it.archived }
        val counts = status.await()?.documents?.bySource
        val experimental = status.await()?.experimental == true
        mutableState.update {
            it.copy(chips = searchSourceChips(registered, counts, experimental, catalog))
        }
        val anchors = personAnchors(person.await()).withSource(registered, counts.orEmpty(), catalog)
        mutableState.update { it.copy(anchors = anchors) }
    }

    /**
     * Reads the indexer's state, and keeps reading while it is starting. Returns once it has
     * settled, or at once for a gateway that has no such route. Call it while the screen shows.
     */
    suspend fun watchIndexer() {
        while (true) {
            try {
                val indexer = gateway.indexer()
                mutableState.update { it.copy(indexer = indexer) }
                if (!indexer.isStarting()) return
                delay(STARTING_POLL_MS)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Throwable) {
                if (error is GatewayException.NotFound || error is GatewayException.Forbidden) {
                    mutableState.update { it.copy(indexer = null) }
                    return
                }
                delay(RETRY_POLL_MS)
            }
        }
    }

    /** Finds who is on the results now showing. */
    suspend fun loadPeople(documentIds: List<String>) {
        if (documentIds.isEmpty()) return
        val found = attempt { gateway.documentPeople(documentIds) } ?: return
        mutableState.update { it.copy(people = found) }
    }

    private suspend fun <T> attempt(read: suspend () -> T): T? = try {
        read()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Throwable) {
        null
    }

    private companion object {
        const val STARTING_POLL_MS = 3_000L
        const val RETRY_POLL_MS = 5_000L
    }
}

/** Adds the busiest account-bearing source, and its provider when that serves more than one of the user's types. */
internal fun SearchAnchors.withSource(
    sources: List<SourceRecord>,
    documentsBySource: Map<String, Int>,
    catalog: SourceCatalog,
): SearchAnchors {
    val top = sources.filter { ':' in it.id }.maxByOrNull { documentsBySource[it.id] ?: 0 } ?: return this
    val type = catalog.typeOf(top.id)
    val provider = catalog.provider(type)?.takeIf { candidate ->
        candidate.id != type && candidate.name.isNotBlank() &&
            sources.map { catalog.typeOf(it.id) }.distinct().count { catalog.provider(it)?.id == candidate.id } > 1
    }
    return copy(
        sourceId = top.id,
        sourceLabel = catalog.familyLabel(top.id),
        providerId = provider?.id,
        providerName = provider?.name,
    )
}
