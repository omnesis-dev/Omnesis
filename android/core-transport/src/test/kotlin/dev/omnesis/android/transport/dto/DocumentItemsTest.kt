// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import java.time.Instant
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Tests for [ItemizedText], [itemFingerprint] and how a declaration is written to the wire. */
class DocumentItemsTest {

    private val morning: Instant = Instant.parse("2026-03-04T08:16:00Z")

    @Test
    fun `fingerprints equal the ones the gateway's own function gives`() {
        // Values computed by `itemFingerprint` in packages/types/src/document-items.ts.
        assertEquals("07h0j2b0k4n83c1hv7cf70dhpby", itemFingerprint(""))
        assertEquals("10ae7sx0m873531p5ba930wkq11", itemFingerprint("a"))
        assertEquals("1k61y451m2mpaj0wzgwnc1wkgu6", itemFingerprint("incoming|120|incoming"))
        assertEquals("0m5og0u12fggbj143gvlp0of6zl", itemFingerprint("outgoing|0|outgoing"))
        assertEquals("0sv1qii182sr0t14l356p158g72", itemFingerprint("incoming|0|missed"))
        assertEquals("0ofa32a0jhzki806eu6iz0lt4la", itemFingerprint("On my way 🎉 明天见"))
        assertEquals("1ciz8e30zykls215952m41gehme", itemFingerprint("x".repeat(1000)))
    }

    @Test
    fun `a fingerprint is short, stable and sensitive to one changed unit`() {
        val one = itemFingerprint("incoming|120|missed")
        assertEquals(27, one.length)
        assertTrue(one.length <= DocumentItemLimits.FINGERPRINT_CHARS)
        assertEquals(one, itemFingerprint("incoming|120|missed"))
        assertNotEquals(one, itemFingerprint("incoming|121|missed"))
        assertNotEquals(one, itemFingerprint("outgoing|120|missed"))
    }

    @Test
    fun `text outside items is body and nothing else`() {
        val out = ItemizedText().append("# Title\n").append("\nfooter")
        val body = out.finish()

        assertEquals("# Title\n\nfooter", body.content)
        assertEquals(DocumentItemsDto(version = 1, items = emptyList()), body.items)
        assertEquals(0, out.count)
        assertEquals(15, out.size)
    }

    @Test
    fun `an item records where it landed and which part is its words`() {
        val out = ItemizedText()
        out.append("# Day\n\n")
        out.item(id = "m1", at = morning, flags = listOf("fromSelf", "fromSelf")) { w ->
            w.append("**08:16** You: ").text("On my").text(" way").append(" _(edited)_")
        }
        out.append("\n")
        out.item(id = "m2", at = morning.plusSeconds(60), author = DocumentItemAuthorDto(name = "Maya")) { w ->
            w.append("- call")
        }
        val body = out.finish()

        assertEquals("# Day\n\n**08:16** You: On my way _(edited)_\n- call", body.content)
        val (first, second) = body.items.items
        assertEquals("m1", first.id)
        assertEquals("2026-03-04T08:16:00Z", first.at)
        assertEquals("**08:16** You: On my way _(edited)_", body.content.substring(first.start, first.end))
        assertEquals("On my way", body.content.substring(first.textStart!!, first.textEnd!!))
        assertEquals(listOf("fromSelf"), first.flags)
        assertNull(first.author)
        assertEquals(itemFingerprint("On my way"), first.fingerprint)

        assertEquals("- call", body.content.substring(second.start, second.end))
        assertEquals(first.end + 1, second.start)
        assertNull(second.textStart)
        assertNull(second.textEnd)
        assertNull(second.flags)
        assertEquals(DocumentItemAuthorDto(name = "Maya"), second.author)
        assertEquals(itemFingerprint(""), second.fingerprint)
        assertEquals(2, out.count)
    }

    @Test
    fun `offsets count UTF-16 units through emoji, CJK and right-to-left text`() {
        val words = listOf("👩‍👩‍👧‍👦 🎉", "明天见", "مرحبا", "😀", "plain")
        val out = ItemizedText()
        out.append("🎉 header 明\n")
        words.forEachIndexed { index, text ->
            if (index > 0) out.append("\n")
            out.item(id = "m$index", at = morning) { w -> w.append("名 🌸: ").text(text).append(" 👍") }
        }
        val body = out.finish()

        assertEquals(words, body.items.items.map { body.content.substring(it.textStart!!, it.textEnd!!) })
        assertEquals(
            words.map { "名 🌸: $it 👍" },
            body.items.items.map { body.content.substring(it.start, it.end) },
        )
        // "🎉 header 明\n" is 12 units: the emoji takes two.
        assertEquals(12, body.items.items[0].start)
        // "名 🌸: " is 6 units, again because the flower takes two.
        assertEquals(18, body.items.items[0].textStart)
        assertEquals(body.content.length, body.items.items.last().end)
    }

    @Test
    fun `a fingerprint is taken over what the caller names instead of the words`() {
        val body = ItemizedText()
            .item(id = "c1", at = morning, fingerprintOf = "incoming|120|missed") { w -> w.append("- call ").text("ignored") }
            .finish()

        assertEquals(itemFingerprint("incoming|120|missed"), body.items.items.single().fingerprint)
    }

    @Test
    fun `an item that renders nothing is not declared and leaves its id free`() {
        val out = ItemizedText()
        out.item(id = "m1", at = morning) { w -> w.text("") }
        out.item(id = "m1", at = morning) { w -> w.text("later") }

        assertEquals(listOf("m1"), out.finish().items.items.map { it.id })
    }

    @Test
    fun `an empty run of words opens no text range and closes none`() {
        val body = ItemizedText()
            .item(id = "m1", at = morning) { w -> w.text("").append("x: ").text("a").text("").text("b") }
            .finish()

        val item = body.items.items.single()
        assertEquals("ab", body.content.substring(item.textStart!!, item.textEnd!!))
    }

    @Test
    fun `the same id twice in one document is refused`() {
        val out = ItemizedText().item(id = "m1", at = morning) { w -> w.append("one") }

        assertThrows(IllegalStateException::class.java) {
            out.item(id = "m1", at = morning) { w -> w.append("two") }
        }
    }

    @Test
    fun `two separate runs of words in one item are refused`() {
        assertThrows(IllegalStateException::class.java) {
            ItemizedText().item(id = "m1", at = morning) { w -> w.text("a").append(" — ").text("b") }
        }
    }

    @Test
    fun `a time with milliseconds keeps them`() {
        val body = ItemizedText()
            .item(id = "m1", at = Instant.ofEpochMilli(1_772_612_160_123L)) { w -> w.append("x") }
            .finish()

        assertEquals("2026-03-04T08:16:00.123Z", body.items.items.single().at)
    }

    private fun document(items: DocumentItemsDto?) = DocumentInputDto(
        providerId = "android",
        sourceId = "android-call-log:local",
        externalId = "call-log:2026-03-04",
        title = "Calls — 2026-03-04",
        content = "- call",
        contentHash = "0".repeat(64),
        metadata = DocumentMetadataDto(documentType = "call-log"),
        sourceCreatedAt = "2026-03-04T00:00:00.000Z",
        sourceUpdatedAt = "2026-03-04T23:59:59.999Z",
        items = items,
    )

    @Test
    fun `a declaration is written with its version, and absent facts are absent keys`() {
        val body = ItemizedText()
            .item(
                id = "7",
                at = morning,
                author = DocumentItemAuthorDto(identifiers = listOf(PersonIdentifierDto("phone", "+15550100123"))),
                fingerprintOf = "incoming|0|missed",
            ) { w -> w.append("- call") }
            .finish()

        val wire = OmnesisJson.parseToJsonElement(OmnesisJson.encodeToString(document(body.items))).jsonObject
        val items = wire["items"]!!.jsonObject
        assertEquals(setOf("version", "items"), items.keys)
        assertEquals(1, items["version"]!!.jsonPrimitive.content.toInt())
        val item = items["items"]!!.jsonArray.single().jsonObject
        assertEquals(setOf("id", "at", "author", "start", "end", "fingerprint"), item.keys)
        assertEquals("7", item["id"]!!.jsonPrimitive.content)
        assertTrue(item["id"]!!.jsonPrimitive.isString)
        assertEquals("2026-03-04T08:16:00Z", item["at"]!!.jsonPrimitive.content)
        assertEquals(0, item["start"]!!.jsonPrimitive.content.toInt())
        assertEquals(6, item["end"]!!.jsonPrimitive.content.toInt())
        assertFalse(item["start"]!!.jsonPrimitive.isString)
        val author = item["author"]!!.jsonObject
        assertEquals(setOf("identifiers"), author.keys)
        val identifier = author["identifiers"]!!.jsonArray.single().jsonObject
        assertEquals("phone", identifier["kind"]!!.jsonPrimitive.content)
        assertEquals("+15550100123", identifier["value"]!!.jsonPrimitive.content)
    }

    @Test
    fun `an empty declaration still names its version and its empty list`() {
        val wire = OmnesisJson.parseToJsonElement(
            OmnesisJson.encodeToString(document(ItemizedText().append("- call").finish().items)),
        ).jsonObject

        val items = wire["items"]!!.jsonObject
        assertEquals(1, items["version"]!!.jsonPrimitive.content.toInt())
        assertEquals(0, items["items"]!!.jsonArray.size)
    }

    @Test
    fun `a document without items has no items key on the wire`() {
        val wire = OmnesisJson.parseToJsonElement(OmnesisJson.encodeToString(document(null))).jsonObject

        assertFalse(wire.containsKey("items"))
    }
}
