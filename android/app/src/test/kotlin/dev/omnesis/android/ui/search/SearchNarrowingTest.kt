// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.IndexerReadiness
import dev.omnesis.android.transport.dto.PersonAlias
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.transport.dto.SerializedDescriptor
import dev.omnesis.android.transport.dto.SourceRecord
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchNarrowingTest {
    // --- source: tokens in the query ----------------------------------------------

    @Test
    fun a_chip_adds_and_removes_its_own_token() {
        assertEquals("source:mail", SourceFilterQuery.toggling("mail", ""))
        assertEquals("budget source:mail", SourceFilterQuery.toggling("mail", " budget "))
        assertEquals("budget review", SourceFilterQuery.toggling("mail", "budget  source:MAIL  review"))
        assertEquals("", SourceFilterQuery.toggling("mail", "source:mail source:\"mail\""))
        assertEquals("a  b", SourceFilterQuery.removing("mail", "a  b source:mail"))
    }

    @Test
    fun only_a_whole_bare_type_lights_a_chip() {
        assertTrue(SourceFilterQuery.contains("mail", "x source:mail"))
        assertTrue(SourceFilterQuery.contains("mail", "\"unfinished source:mail"))
        assertFalse(SourceFilterQuery.contains("mail", "source:mail:work"))
        assertFalse(SourceFilterQuery.contains("mail", "resource:mail"))
        assertFalse(SourceFilterQuery.contains("mail", "\"notes source:mail\""))
        assertFalse(SourceFilterQuery.contains("mail", "source:"))
    }

    // --- chips ------------------------------------------------------------------------

    private suspend fun catalog() = SourceCatalog().apply {
        load(
            {
                listOf(
                    SerializedDescriptor("mail", "Mail", provider = SerializedDescriptor.Provider("acme", "Acme")),
                    SerializedDescriptor("files", "Files", provider = SerializedDescriptor.Provider("acme", "Acme")),
                    SerializedDescriptor("lab", "Lab", experimental = true),
                )
            },
            { emptyMap() },
        )
    }

    private val sources = listOf(
        SourceRecord("files:local", "files"),
        SourceRecord("mail:work", "mail"),
        SourceRecord("mail:home", "mail"),
        SourceRecord("lab:local", "lab"),
        SourceRecord("notes:local", "notes"),
        SourceRecord("old:local", "old", archived = true),
    )
    private val counts = mapOf("files:local" to 5, "mail:work" to 4, "mail:home" to 3, "lab:local" to 90, "old:local" to 9)

    @Test
    fun chips_fold_accounts_and_put_the_fullest_first() = runTest {
        val chips = searchSourceChips(sources, counts, experimental = false, catalog())
        assertEquals(listOf("mail" to 7, "files" to 5), chips.map { it.type to it.documentCount })
        assertEquals("Mail", chips.first().label)
        assertEquals("lab", searchSourceChips(sources, counts, experimental = true, catalog()).first().type)
    }

    @Test
    fun chips_without_counts_offer_every_type() = runTest {
        val chips = searchSourceChips(sources, null, experimental = false, catalog())
        assertEquals(setOf("files", "mail", "notes"), chips.map { it.type }.toSet())
    }

    // --- help examples -------------------------------------------------------------------

    @Test
    fun help_names_only_what_the_corpus_holds() = runTest {
        val maya = PersonDetail("p1", "Maya Reeves", aliases = listOf(PersonAlias(id = "a", aliasType = "email", alias = "maya.reeves@example.com")))
        val anchors = personAnchors(maya).withSource(sources.filterNot { it.archived }.take(3), counts, catalog())
        assertEquals("Maya", anchors.firstName)
        assertEquals("maya.reeves@example.com", anchors.personEmail)
        assertEquals("files:local", anchors.sourceId)
        assertEquals("files", anchors.sourceType)
        assertEquals("acme", anchors.providerId)

        assertNull(personAnchors(PersonDetail("p2", "+1 (555) 010-0142")).firstName)
        assertEquals(SearchAnchors(), personAnchors(null).withSource(emptyList(), emptyMap(), catalog()))
        assertNull(
            "a provider serving one type says no more than the type",
            personAnchors(null).withSource(sources.take(1), counts, catalog()).providerId,
        )
    }

    // --- facets ------------------------------------------------------------------------------

    private fun result(id: String, source: String, type: String) =
        SearchResultItem(documentId = id, sourceId = source, documentType = type, title = id,
            sourceCreatedAt = "2026-03-04T07:00:00Z", chunkText = "", score = 0.5)

    @Test
    fun facets_count_the_loaded_results() {
        val facets = searchFacets(
            listOf(result("1", "mail:work", "email"), result("2", "files:local", "file"), result("3", "mail:work", "email")),
        )
        assertEquals(listOf(SearchFacet("email", 2), SearchFacet("file", 1)), facets.types)
        assertEquals(listOf(SearchFacet("mail:work", 2), SearchFacet("files:local", 1)), facets.sources)
        assertTrue(facets.isUseful)
        assertFalse(searchFacets(listOf(result("1", "mail:work", "email"))).isUseful)
        assertFalse(searchFacets(emptyList()).isUseful)
    }

    @Test
    fun narrowing_adds_a_filter_once() {
        assertEquals("budget type:email", narrowedQuery(" budget ", "type", "email"))
        assertEquals("budget TYPE:email", narrowedQuery("budget TYPE:email", "type", "email"))
        assertEquals("source:\"files:my laptop\"", narrowedQuery("", "source", "files:my laptop"))
        assertEquals("source:mail:work source:mail", narrowedQuery("source:mail:work", "source", "mail"))
    }

    // --- indexer state ---------------------------------------------------------------------------

    @Test
    fun a_whole_or_unreported_or_unknown_indexer_says_nothing() {
        assertNull(indexerNotice(null))
        assertNull(indexerNotice(IndexerReadiness(status = "ready")))
        assertNull(indexerNotice(IndexerReadiness(status = "a-state-from-the-future", reason = "x")))
        assertNull(indexerNotice(IndexerReadiness()))
    }

    @Test
    fun each_way_of_searching_on_keywords_alone_is_told_apart() {
        assertEquals(
            IndexerNotice.Warming(42, "warmup", null),
            indexerNotice(IndexerReadiness(status = "loading-model", progress = 0.42, stage = "warmup", message = "")),
        )
        assertEquals(IndexerNotice.Warming(null, null, null), indexerNotice(IndexerReadiness(status = "spawning")))
        assertEquals(IndexerNotice.Failed("worker exited"), indexerNotice(IndexerReadiness(status = "failed", reason = "worker exited")))
        assertEquals(
            IndexerNotice.NeedsModel(false, "Embedding model not found"),
            indexerNotice(IndexerReadiness(status = "disabled", reason = "Embedding model not found")),
        )
        assertEquals(
            "turned off on purpose, so there is nothing to diagnose",
            IndexerNotice.NeedsModel(true, null),
            indexerNotice(
                IndexerReadiness(
                    status = "disabled", keywordIndexingActive = true,
                    reason = "Embedder assignment disabled; keyword indexing active",
                ),
            ),
        )
        assertEquals(IndexerNotice.Disabled("other"), indexerNotice(IndexerReadiness(status = "disabled", reason = "other")))
    }
}
