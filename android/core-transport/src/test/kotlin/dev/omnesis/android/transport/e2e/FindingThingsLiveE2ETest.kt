// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.AgentClient
import dev.omnesis.android.transport.client.NotesClient
import dev.omnesis.android.transport.client.SearchClient
import dev.omnesis.android.transport.dto.CreateMergeRuleBody
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.transport.dto.ShareNote
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.EnrichShare
import dev.omnesis.android.transport.dto.CreateNoteBody
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.transport.dto.OmnesisJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

/** People, what a document says about itself, notes and past conversations, against a live gateway. */
class FindingThingsLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var search: SearchClient

    @Before
    fun setUp() {
        live = LiveGateway.open()
        search = SearchClient(live.http)
    }

    /** The app has no list of these, so the test asks the gateway's own read-only SQL. */
    private suspend fun documentsNamingADate(): List<String> {
        val sql = """{"sql":"SELECT DISTINCT document_id FROM document_extracted_dates ORDER BY document_id LIMIT 30"}"""
        val body = sql.toRequestBody("application/json".toMediaType())
        val request = live.http.newRequest(live.http.urlForSegments(listOf("sql"))).post(body).build()
        val rows = OmnesisJson.parseToJsonElement(live.http.execute(request, readOnly = true)).jsonObject.getValue("rows").jsonArray
        return rows.map { it.jsonArray.first().jsonPrimitive.content }
    }

    @Test
    fun aDocumentNamesItsPeopleAndDates() = runBlocking<Unit> {
        val readiness = search.readiness()
        // "disabled" is a host without the embedding model, where search answers by keyword.
        assertTrue(readiness.indexer?.status.orEmpty(), readiness.indexer?.status in setOf("ready", "disabled"))
        assertTrue(readiness.graphContextAvailable)
        val jane = search.people("Jane Doe", limit = 1).single()
        val documents = search.personDocuments(jane.id).map { it.id }
        val named = search.documentPeople(documents)
        assertTrue(named.values.any { entry -> entry.people.any { it.personId == jane.id && it.canonicalName == "Jane Doe" } })
        // The gateway leaves out the mentions it judged to be noise, so the first few may name none.
        val dated = documentsNamingADate().any { id ->
            search.documentDates(id).any { it.text.isNotBlank() && it.resolvedStart != null }
        }
        assertTrue(dated)
        // The corpus holds no Brain annotation and no judged merge.
        failure<GatewayException.NotFound> { search.annotationDependents("doc", "missing") }
        failure<GatewayException.NotFound> { search.mergeDecision("missing") }
    }

    @Test
    fun aMergeRuleJoinsAnAddressUntilItIsDeleted() = runBlocking<Unit> {
        val jane = search.people("Jane Doe", limit = 1).single()
        val email = search.person(jane.id).aliases.first { it.aliasType == "email" }.alias
        val before = search.mergeRules().map { it.id }.toSet()
        search.createMergeRule(
            CreateMergeRuleBody(MergeRuleSide("email", email), MergeRuleSide("email", "jane@example.org"), "a", "The same person"),
        )
        val rule = search.mergeRules().single { it.id !in before }
        assertEquals("user", rule.kind)
        assertEquals("The same person", rule.reason)
        assertEquals("jane@example.org", rule.sideB.alias)
        val ofJane = search.personMergeRules(jane.id, limit = 25)
        assertTrue(ofJane.rules.any { it.id == rule.id })
        assertEquals(false, ofJane.pageInfo?.hasMore)
        val groups = search.mergeRuleGroups(limit = 25)
        assertTrue(groups.items.any { rule.id in it.ruleIds && it.sources.any { source -> source.ruleId == rule.id } })
        search.deleteMergeRule(rule.id)
        assertTrue(search.mergeRules().none { it.id == rule.id })
    }

    @Test
    fun peopleMergedTogetherAreSeparatedTogether() = runBlocking<Unit> {
        val people = search.people(limit = 50).filterNot { it.isSelf }.takeLast(2)
        val merged = search.mergeCluster(people.map { it.id }, "Fictional duplicate")
        assertTrue(merged.rulesCreated >= 1)
        assertTrue(search.mergeRules().any { it.groupId == merged.groupId })
        search.deleteMergeRuleGroup(merged.groupId!!)
        assertTrue(search.mergeRules().none { it.groupId == merged.groupId })
    }

    @Test
    fun theOwnerSaysWhichPersonTheyAre() = runBlocking<Unit> {
        val chosen = search.setSelf("john.smith@example.com")
        assertTrue(search.person(chosen.personId).isSelf)
        // Once somebody is, there is nobody to propose.
        assertNull(search.selfCandidate())
    }

    @Test
    fun sharePreservesAnnotationOrderAndOriginalAcrossRetry() = runBlocking<Unit> {
        val notes = NotesClient(live.http)
        val file = java.nio.file.Files.createTempFile("guide", ".txt").toFile()
        val note = ShareNote(
            UUID.randomUUID().toString(), Instant.now().toString(), "android-share",
            listOf(
                ShareItem.Link("https://127.0.0.1/private", LinkDepth.OFF),
                ShareItem.Attachment("guide.txt", "text/plain", keepOriginal = true),
            ),
            text = "Check the shelf width",
        )
        try {
            file.writeText("Shelf width 71 cm")
            val created = notes.share(note, mapOf(1 to file))
            try {
                assertEquals(note.id, created.id)
                assertEquals(created.id, notes.share(note, mapOf(1 to file)).id)
                val receipt = eventually("attachment extraction", { notes.shareReceipt(created.id) }) { it.status != "pending" }
                assertEquals(listOf("url", "file"), receipt.items.map { it.kind })
                assertTrue(receipt.items[1].text.orEmpty().contains("Shelf width 71 cm"))
                assertEquals(file.readText(), notes.shareOriginal(created.id, 1).decodeToString())
                assertEquals(1, notes.history().entries.count { it.id == created.id })
                notes.enrichShare(created.id, EnrichShare(0, LinkDepth.METADATA))
                eventually("private destination refused", { notes.shareReceipt(created.id) }) {
                    it.items.first().status == "blocked"
                }
            } finally { notes.delete(created.id) }
        } finally { file.delete() }
    }

    @Test
    fun appendRetryKeepsOneNoteAndNeverRetainsPixelsEvenForAStaleClient() = runBlocking<Unit> {
        val notes = NotesClient(live.http)
        val note = ShareNote(
            UUID.randomUUID().toString(), Instant.now().toString(), "android-share",
            listOf(ShareItem.Quote("The doorway faces east.")), text = "Visit the studio",
        )
        val extra = note.copy(
            id = UUID.randomUUID().toString(), appendTo = note.id, text = "Bring a tripod",
            items = listOf(
                ShareItem.Link("https://127.0.0.1/studio", LinkDepth.OFF, offsetSeconds = 83),
                ShareItem.Attachment("ticket.png", "image/png", keepOriginal = true),
            ),
        )
        val file = java.nio.file.Files.createTempFile("ticket", ".png").toFile()
        try {
            // One gray pixel. No external media or image processor needed.
            file.writeBytes(java.util.Base64.getDecoder().decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            ))
            notes.share(note, emptyMap())
            try {
                repeat(2) { assertEquals(note.id, notes.share(extra, mapOf(1 to file)).id) }
                val receipt = eventually("appended image", { notes.shareReceipt(note.id) }) { it.status != "pending" }
                assertEquals(listOf("text", "url", "file"), receipt.items.map { it.kind })
                assertEquals("The doorway faces east.", receipt.items.first().text)
                assertEquals(83, receipt.items[1].offsetSeconds)
                assertEquals(false, receipt.items.last().hasOriginal)
                failure<GatewayException.NotFound> { notes.shareOriginal(note.id, 2) }
                val saved = notes.history().entries.single { it.id == note.id || it.id == extra.id }
                assertEquals("Visit the studio\n\nBring a tripod", saved.text)
            } finally { notes.delete(note.id) }
            failure<GatewayException.NotFound> { notes.shareReceipt(note.id) }
        } finally { file.delete() }
    }

    @Test
    fun aNoteIsFoundOnItsDay() = runBlocking<Unit> {
        val notes = NotesClient(live.http)
        val now = Instant.now()
        val day = now.atZone(ZoneOffset.UTC).toLocalDate().toString()
        val note = notes.create(
            CreateNoteBody(
                id = UUID.randomUUID().toString(),
                text = "Book the fictional pottery class for 14 March 2027.",
                capturedAt = now.toString(),
                capturedTimeZoneId = "UTC",
                capturedUtcOffsetSeconds = 0,
                surface = "android-app",
            ),
        )
        try {
            assertTrue(notes.day(day).entries.any { it.id == note.id })
            assertTrue(notes.history().entries.any { it.id == note.id })
            val provenance = eventually("the day's document", { notes.provenance(day, "UTC") }) { it.documentId != null }
            assertTrue(provenance.mentions.all { it.id.isNotBlank() && it.label.isNotBlank() })
        } finally {
            notes.delete(note.id)
        }
        assertTrue(notes.day(day).entries.none { it.id == note.id })
    }

    @Test
    fun aPastConversationIsFoundByItsWords() = runBlocking<Unit> {
        val agent = AgentClient(live.http)
        val found = agent.conversationPage(query = "pottery").conversations.single { it.sessionId == live.fixture.conversationId }
        assertTrue(found.title.contains("pottery"))
        assertTrue(found.messageCount >= 2)
        assertTrue(agent.conversationPage(query = "zeppelin").conversations.isEmpty())
    }
}
