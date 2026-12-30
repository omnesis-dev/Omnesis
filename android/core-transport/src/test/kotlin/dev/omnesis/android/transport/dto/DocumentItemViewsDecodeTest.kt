// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** `items` and `continuation` of `GET /documents/:id` on the wire. All fixture data is invented. */
class DocumentItemViewsDecodeTest {

    private fun document(extra: String): DocumentDetail = OmnesisJson.decodeFromString(
        """{"id":"doc-1","provider_id":"chat:demo","source_id":"chat:demo","external_id":"team/2026-03-02",
           "title":"Team — 2 March","content":"**08:16** Maya: On my way","content_hash":"h",
           "source_created_at":"2026-03-02T08:16:00.000Z"$extra}""",
    )

    @Test
    fun a_document_without_items_decodes_with_every_item_field_absent() {
        val doc = document("")
        assertNull(doc.items)
        assertNull(doc.itemNoun)
        assertNull(doc.continuation)
        assertEquals("**08:16** Maya: On my way", doc.content)
    }

    @Test
    fun explicit_nulls_decode_as_absent() {
        val doc = document(""","items":null,"itemNoun":null,"continuation":null""")
        assertNull(doc.items)
        assertNull(doc.itemNoun)
        assertNull(doc.continuation)
    }

    @Test
    fun an_item_says_its_words_were_transcribed_only_when_the_gateway_does() {
        fun item(extra: String) = document(""","items":[{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":25$extra}]""")
            .items!!.single()
        assertTrue(item(""","transcribed":true""").transcribed)
        assertFalse(item("").transcribed)
    }

    @Test
    fun an_item_reads_with_its_range_author_parent_and_flags() {
        val doc = document(
            ""","items":[
                 {"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":25,"textStart":16,"textEnd":25,
                  "flags":["edited","mentionsSelf"],
                  "author":{"name":"Maya","personId":"p-maya","personName":"Maya Reeves"},
                  "parent":{"id":"m0","documentId":"doc-0","title":"Team — 1 March","at":"2026-03-01T21:02:00.000Z",
                            "authorName":"Jamie Lopez"}}],"itemNoun":"message"""",
        )
        assertEquals("message", doc.itemNoun)
        assertEquals("Jamie Lopez", doc.items!!.single().parent!!.authorName)
        val item = doc.items!!.single()
        assertEquals("m1", item.id)
        assertEquals("2026-03-02T08:16:00.000Z", item.at)
        assertEquals(0, item.start)
        assertEquals(25, item.end)
        assertEquals("On my way", doc.content.substring(item.textStart!!, item.textEnd!!))
        assertEquals(listOf(DocumentItemViewFlags.EDITED, DocumentItemViewFlags.MENTIONS_SELF), item.flags)
        assertEquals("Maya", item.author!!.name)
        assertEquals("p-maya", item.author!!.personId)
        assertEquals("Maya Reeves", item.author!!.personName)
        assertFalse(item.author!!.isSelf)
        assertFalse(item.author!!.isAgent)
        assertEquals("m0", item.parent!!.id)
        assertEquals("doc-0", item.parent!!.documentId)
        assertEquals("Team — 1 March", item.parent!!.title)
        assertEquals("2026-03-01T21:02:00.000Z", item.parent!!.at)
    }

    @Test
    fun an_item_with_only_its_required_fields_reads() {
        val item = document(""","items":[{"id":"sys","at":"2026-03-02T07:00:00.000Z","start":0,"end":5,"flags":["system"]}]""")
            .items!!.single()
        assertNull(item.textStart)
        assertNull(item.textEnd)
        assertNull(item.author)
        assertNull(item.parent)
        assertEquals(listOf(DocumentItemViewFlags.SYSTEM), item.flags)
    }

    @Test
    fun a_missing_flags_list_reads_as_no_flags() {
        val item = document(""","items":[{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5}]""").items!!.single()
        assertTrue(item.flags.isEmpty())
    }

    @Test
    fun unknown_flags_and_unknown_keys_are_kept_or_ignored_without_failing() {
        val item = document(
            ""","items":[{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5,
                 "flags":["edited","pinned","🚩"],"reactions":{"👍":2},
                 "author":{"name":"Maya","kind":"hologram","badge":"gold"},
                 "parent":{"id":"m0","depth":3}}],"layout":"future"""",
        ).items!!.single()
        assertEquals(listOf("edited", "pinned", "🚩"), item.flags)
        assertEquals("hologram", item.author!!.kind)
        assertFalse(item.author!!.isAgent)
        assertEquals("m0", item.parent!!.id)
        assertNull(item.parent!!.documentId)
    }

    @Test
    fun self_and_agent_authors_read() {
        val items = document(
            ""","items":[
                 {"id":"a","at":"2026-03-02T08:16:00.000Z","start":0,"end":5,"author":{"name":"You","isSelf":true,"personId":"self"}},
                 {"id":"b","at":"2026-03-02T08:17:00.000Z","start":5,"end":9,"author":{"kind":"agent","name":"Build bot"}}]""",
        ).items!!
        assertTrue(items[0].author!!.isSelf)
        assertFalse(items[0].author!!.isAgent)
        assertTrue(items[1].author!!.isAgent)
        assertNull(items[1].author!!.personId)
    }

    @Test
    fun names_keep_emoji_cjk_and_right_to_left_text() {
        val items = document(
            ""","items":[
                 {"id":"a","at":"2026-03-02T08:16:00.000Z","start":0,"end":5,"author":{"name":"Maya 🧗‍♀️"}},
                 {"id":"b","at":"2026-03-02T08:17:00.000Z","start":5,"end":9,"author":{"name":"山田 太郎"}},
                 {"id":"c","at":"2026-03-02T08:18:00.000Z","start":9,"end":12,"author":{"name":"נועה לוי"}}]""",
        ).items!!
        assertEquals(listOf("Maya 🧗‍♀️", "山田 太郎", "נועה לוי"), items.map { it.author!!.name })
    }

    @Test
    fun a_gateway_that_names_no_noun_or_no_parent_author_leaves_both_absent() {
        val doc = document(""","items":[{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5,"parent":{"id":"m0"}}]""")
        assertNull(doc.itemNoun)
        assertNull(doc.items!!.single().parent!!.authorName)
    }

    @Test
    fun an_item_noun_that_is_not_a_word_decodes_as_absent_and_keeps_the_items() {
        for (value in listOf("7", "true", """["call"]""", """{"one":"call"}""", "\"\"", "\"  \"")) {
            val doc = document(""","items":[{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5}],"itemNoun":$value""")
            assertNull("itemNoun=$value", doc.itemNoun)
            assertEquals(1, doc.items!!.size)
        }
    }

    @Test
    fun an_items_value_that_is_not_a_list_decodes_as_absent() {
        for (value in listOf(""""none"""", "7", "true", """{"version":1,"items":[]}""")) {
            val doc = document(""","items":$value""")
            assertNull("items=$value", doc.items)
            assertEquals("doc-1", doc.id)
        }
    }

    @Test
    fun one_unreadable_item_makes_the_whole_list_absent() {
        val broken = listOf(
            // No id.
            """{"at":"2026-03-02T08:16:00.000Z","start":0,"end":5}""",
            // No range.
            """{"id":"m1","at":"2026-03-02T08:16:00.000Z"}""",
            // A fractional offset.
            """{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0.5,"end":5}""",
            // An offset that is not a number.
            """{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":"first","end":5}""",
            // Flags that are not a list.
            """{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5,"flags":"edited"}""",
            // An author that is not an object.
            """{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5,"author":"Maya"}""",
            // A parent without an id.
            """{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5,"parent":{"title":"Team"}}""",
            // Not an object at all.
            "7",
        )
        val good = """{"id":"m0","at":"2026-03-02T08:15:00.000Z","start":0,"end":5}"""
        for (item in broken) {
            val doc = document(""","items":[$good,$item]""")
            assertNull("item=$item", doc.items)
            assertEquals("**08:16** Maya: On my way", doc.content)
        }
    }

    @Test
    fun an_empty_items_list_reads_as_an_empty_list() {
        assertEquals(emptyList<DocumentItemView>(), document(""","items":[]""").items)
    }

    @Test
    fun a_continuation_reads_with_its_parts() {
        val continuation = document(
            ""","continuation":{"part":2,"parts":3,"documents":[{"id":"doc-0","part":1},{"id":"doc-1","part":2},{"id":"doc-2","part":3}]}""",
        ).continuation
        assertNotNull(continuation)
        assertEquals(2, continuation!!.part)
        assertEquals(3, continuation.parts)
        assertEquals(listOf("doc-0" to 1, "doc-1" to 2, "doc-2" to 3), continuation.documents.map { it.id to it.part })
    }

    @Test
    fun a_continuation_without_readable_parts_reads_with_none() {
        val continuation = document(""","continuation":{"part":1,"parts":2,"of":"future"}""").continuation!!
        assertEquals(1, continuation.part)
        assertEquals(2, continuation.parts)
        assertTrue(continuation.documents.isEmpty())
    }

    @Test
    fun an_unreadable_continuation_decodes_as_absent_and_keeps_the_items() {
        for (value in listOf(""""2 of 3"""", "[1,2]", """{"part":"second","parts":3}""", """{"parts":3}""", """{"part":1,"parts":2,"documents":[{"part":1}]}""")) {
            val doc = document(""","items":[{"id":"m1","at":"2026-03-02T08:16:00.000Z","start":0,"end":5}],"continuation":$value""")
            assertNull("continuation=$value", doc.continuation)
            assertEquals(1, doc.items!!.size)
        }
    }
}
