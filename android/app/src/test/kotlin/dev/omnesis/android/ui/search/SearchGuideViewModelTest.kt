// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.DocumentPeople
import dev.omnesis.android.transport.dto.DocumentPerson
import dev.omnesis.android.transport.dto.IndexerReadiness
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.StatusSnapshot
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SearchGuideViewModelTest {
    @Before fun setUp() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @After fun tearDown() { Dispatchers.resetMain() }

    private class Gateway : SearchGuideGateway {
        val indexer = ArrayDeque<() -> IndexerReadiness?>()
        var indexerReads = 0
        var sources: () -> List<SourceRecord> = { listOf(SourceRecord("mail:work", "mail"), SourceRecord("files:local", "files")) }
        var status: () -> StatusSnapshot = {
            StatusSnapshot(documents = StatusSnapshot.Documents(bySource = mapOf("mail:work" to 4)))
        }
        override suspend fun indexer(): IndexerReadiness? { indexerReads++; return indexer.removeFirst()() }
        override suspend fun sources() = sources.invoke()
        override suspend fun status() = status.invoke()
        override suspend fun people() = listOf(
            PersonSummary(id = "self", canonicalName = "You", isSelf = true),
            PersonSummary(id = "p1", canonicalName = "Maya Reeves"),
        )
        override suspend fun person(id: String) = PersonDetail(id = id, canonicalName = "Maya Reeves")
        var documentPeople: () -> Map<String, DocumentPeople> = { emptyMap() }
        val asked = mutableListOf<List<String>>()
        override suspend fun documentPeople(ids: List<String>): Map<String, DocumentPeople> { asked += ids; return documentPeople() }
        override suspend fun loadCatalog(catalog: SourceCatalog) = throw IOException("offline")
    }

    @Test
    fun loads_the_chips_and_the_examples() {
        val vm = SearchGuideViewModel(Gateway(), SourceCatalog())
        assertEquals(listOf("mail"), vm.state.value.chips.map { it.type })
        assertEquals("Maya", vm.state.value.anchors.firstName)
        assertEquals("mail:work", vm.state.value.anchors.sourceId)
    }

    @Test
    fun a_phone_that_may_not_list_sources_gets_no_chips_and_keeps_the_rest() {
        val vm = SearchGuideViewModel(Gateway().apply { sources = { throw GatewayException.Forbidden() } }, SourceCatalog())
        assertEquals(emptyList<SearchSourceChip>(), vm.state.value.chips)
        assertNull(vm.state.value.anchors.sourceId)
        assertEquals("Maya", vm.state.value.anchors.firstName)
    }

    @Test
    fun without_counts_every_registered_type_is_offered() {
        val vm = SearchGuideViewModel(Gateway().apply { status = { throw IOException("offline") } }, SourceCatalog())
        assertEquals(setOf("mail", "files"), vm.state.value.chips.map { it.type }.toSet())
    }

    @Test
    fun a_starting_indexer_is_followed_until_it_settles() = runTest {
        val gateway = Gateway().apply {
            indexer += { IndexerReadiness(status = "spawning") }
            indexer += { throw IOException("offline") }
            indexer += { IndexerReadiness(status = "ready") }
        }
        val vm = SearchGuideViewModel(gateway, SourceCatalog())
        vm.watchIndexer()
        assertEquals(3, gateway.indexerReads)
        assertEquals("ready", vm.state.value.indexer?.status)
    }

    @Test
    fun a_gateway_without_the_route_or_the_field_is_asked_once() = runTest {
        for (answer in listOf<() -> IndexerReadiness?>(
            { throw GatewayException.NotFound() }, { throw GatewayException.Forbidden() }, { null },
        )) {
            val gateway = Gateway().apply { indexer += answer }
            val vm = SearchGuideViewModel(gateway, SourceCatalog())
            vm.watchIndexer()
            assertEquals(1, gateway.indexerReads)
            assertNull(vm.state.value.indexer)
        }
    }

    @Test
    fun results_show_without_their_people_when_those_cannot_be_read() = runTest {
        val found = mapOf("d1" to DocumentPeople(listOf(DocumentPerson("p1", "Maya Reeves"))))
        val gateway = Gateway().apply { documentPeople = { found } }
        val vm = SearchGuideViewModel(gateway, SourceCatalog())
        vm.loadPeople(emptyList())
        vm.loadPeople(listOf("d1", "d2"))
        assertEquals(listOf(listOf("d1", "d2")), gateway.asked)
        assertEquals(found, vm.state.value.people)
        gateway.documentPeople = { throw GatewayException.NotFound() }
        vm.loadPeople(listOf("d3"))
        assertEquals(found, vm.state.value.people)
    }

    @Test
    fun people_fill_four_places_and_the_last_counts_the_rest() {
        fun people(vararg ids: String, total: Int? = null) = DocumentPeople(ids.map { DocumentPerson(it, it) }, total).shown()
        assertEquals(listOf("a", "b", "c", "d"), people("a", "b", "a", "c", "d").people.map { it.personId })
        assertEquals(0, people("a", "b", "c", "d").more)
        assertEquals(3, people("a", "b", "c", "d", "e").people.size)
        assertEquals(6, people("a", "b", "c", "d", "e", total = 9).more)
        assertEquals(0, people(total = 3).more)
    }
}
