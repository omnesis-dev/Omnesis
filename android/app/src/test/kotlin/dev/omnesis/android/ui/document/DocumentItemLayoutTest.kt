// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import dev.omnesis.android.transport.dto.DocumentContinuationPart
import dev.omnesis.android.transport.dto.DocumentContinuationView
import dev.omnesis.android.transport.dto.DocumentItemAuthorView
import dev.omnesis.android.transport.dto.DocumentItemParentView
import dev.omnesis.android.transport.dto.DocumentItemView
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** Cutting a body by its items. All fixture data is invented. */
class DocumentItemLayoutTest {

    private fun maya() = DocumentItemAuthorView(name = "Maya", personId = "p-maya", personName = "Maya Reeves")

    private fun ItemizedDocument.items(): List<ItemSegment> = segments.filterIsInstance<ItemSegment>()

    // MARK: - Fallback to the plain body

    @Test
    fun no_items_means_no_itemized_body() {
        assertNull(itemizeDocument("Plain body", null))
        assertNull(itemizeDocument("Plain body", emptyList()))
    }

    private fun one(start: Int, end: Int, textStart: Int? = null, textEnd: Int? = null, id: String = "m1") =
        DocumentItemView(id = id, at = "2026-03-02T08:16:00.000Z", start = start, end = end, textStart = textStart, textEnd = textEnd)

    @Test
    fun a_range_outside_the_body_falls_back() {
        assertNull(itemizeDocument("Hello", listOf(one(0, 6))))
        assertNull(itemizeDocument("Hello", listOf(one(-1, 3))))
        assertNull(itemizeDocument("Hello", listOf(one(5, 9))))
        assertNull(itemizeDocument("", listOf(one(0, 1))))
    }

    @Test
    fun an_empty_or_reversed_range_falls_back() {
        assertNull(itemizeDocument("Hello", listOf(one(2, 2))))
        assertNull(itemizeDocument("Hello", listOf(one(3, 1))))
    }

    @Test
    fun overlapping_or_out_of_order_items_fall_back() {
        assertNull(itemizeDocument("Hello there", listOf(one(0, 6, id = "a"), one(5, 11, id = "b"))))
        assertNull(itemizeDocument("Hello there", listOf(one(6, 11, id = "b"), one(0, 5, id = "a"))))
    }

    @Test
    fun adjacent_items_are_accepted() {
        val doc = itemizeDocument("Hello there", listOf(one(0, 5, id = "a"), one(5, 11, id = "b")))!!
        assertEquals(listOf("item:a", "item:b"), doc.segments.map { it.key })
    }

    @Test
    fun a_duplicate_id_falls_back() {
        assertNull(itemizeDocument("Hello there", listOf(one(0, 5), one(6, 11))))
    }

    @Test
    fun a_words_range_outside_its_item_half_declared_or_empty_falls_back() {
        val body = "Maya: Hello there"
        assertNotNull(itemizeDocument(body, listOf(one(0, 17, 6, 17))))
        assertNull(itemizeDocument(body, listOf(one(6, 17, 0, 11))))
        assertNull(itemizeDocument(body, listOf(one(0, 11, 6, 17))))
        assertNull(itemizeDocument(body, listOf(one(0, 17, 6, null))))
        assertNull(itemizeDocument(body, listOf(one(0, 17, null, 11))))
        assertNull(itemizeDocument(body, listOf(one(0, 17, 8, 8))))
        assertNull(itemizeDocument(body, listOf(one(0, 17, 11, 6))))
    }

    @Test
    fun an_offset_inside_a_surrogate_pair_falls_back() {
        // "🎉" is two UTF-16 code units, at 6 and 7.
        val body = "Maya: 🎉 done"
        assertEquals(13, body.length)
        assertNotNull(itemizeDocument(body, listOf(one(0, 13, 6, 13))))
        assertNotNull(itemizeDocument(body, listOf(one(0, 13, 6, 8))))
        assertNull("words start inside the pair", itemizeDocument(body, listOf(one(0, 13, 7, 13))))
        assertNull("words end inside the pair", itemizeDocument(body, listOf(one(0, 13, 6, 7))))
        assertNull("item ends inside the pair", itemizeDocument(body, listOf(one(0, 7))))
        assertNull("item starts inside the pair", itemizeDocument(body, listOf(one(0, 6, id = "a"), one(7, 13, id = "b"))))
    }

    @Test
    fun one_bad_item_among_many_falls_back_for_the_whole_body() {
        val body = ItemBodyBuilder()
        repeat(50) { body.item("m$it", leadIn = "**08:16** Maya: ", words = "Message $it", author = maya()).outside("\n") }
        assertNotNull(body.itemize())
        val broken = body.items.toMutableList().also { it[30] = it[30].copy(end = it[30].end + 5) }
        assertNull(itemizeDocument(body.content, broken))
    }

    // MARK: - Segments

    @Test
    fun a_chat_day_is_cut_into_its_title_and_messages() {
        val body = ItemBodyBuilder()
            .outside("# Team — 2 March\n")
            .outside("\n").item("m1", leadIn = "**08:16** Maya: ", words = "On my way", author = maya())
            .outside("\n").item("m2", at = "2026-03-02T08:17:00.000Z", leadIn = "**08:17** You: ", words = "See you there",
                tail = " _(edited)_", author = DocumentItemAuthorView(name = "You", isSelf = true), flags = listOf("fromSelf", "edited"))
            .outside("\n")
        val doc = body.itemize()!!
        assertEquals(listOf("text:0", "item:m1", "item:m2"), doc.segments.map { it.key })
        assertEquals("# Team — 2 March", (doc.segments[0] as OutsideSegment).text)
        val (first, second) = doc.items()
        assertEquals("On my way", first.words)
        assertEquals("", first.details)
        assertEquals("", first.trailer)
        assertEquals("", first.quotes)
        assertFalse(first.literalWords)
        assertEquals(Instant.parse("2026-03-02T08:16:00Z"), first.at)
        assertEquals("p-maya", first.author!!.personId)
        assertEquals("See you there", second.words)
        assertEquals("", second.details)
        assertEquals("(edited)", second.trailer)
        assertTrue(second.isEdited)
        assertFalse(second.mentionsSelf)
        assertFalse(second.isSystem)
        assertEquals(2, doc.itemCount)
        assertEquals(1, doc.indexOf("m1"))
        assertEquals(2, doc.indexOf("m2"))
        assertNull(doc.indexOf("m3"))
        assertSame(second, doc.item("m2"))
    }

    @Test
    fun words_are_cut_exactly_with_emoji_surrogate_pairs_cjk_and_right_to_left_text() {
        val words = listOf(
            "🎉🎉 party at 9 👩‍👩‍👧‍👦",
            "𝒳 marks the spot 𐐷",
            "明日の会議は十時からです。",
            "نلتقي غدًا في الساعة ٩ صباحًا",
            "שלום Maya, מה שלומך?",
            "été 🇫🇷",
        )
        val body = ItemBodyBuilder().outside("# 山田 太郎 と 🎉\n")
        words.forEachIndexed { index, text ->
            body.outside("\n").item(
                "m$index", leadIn = "**08:16** 山田 🧗‍♀️: ", words = text, tail = " 👍",
                author = DocumentItemAuthorView(name = "山田 🧗‍♀️"),
            )
        }
        val doc = body.itemize()!!
        assertEquals(words, doc.items().map { it.words })
        doc.items().forEach {
            assertEquals("", it.details)
            assertEquals("👍", it.trailer)
        }
        assertEquals("# 山田 太郎 と 🎉", (doc.segments.first() as OutsideSegment).text)
        // Every character of the body is in exactly one segment or is the whitespace between two.
        assertEquals(1 + words.size, doc.segments.size)
    }

    @Test
    fun blank_text_between_items_makes_no_segment_and_text_after_the_last_item_is_kept() {
        val doc = ItemBodyBuilder()
            .item("a", leadIn = "- 09:14 ", words = "One").outside("\n\n  \n")
            .item("b", leadIn = "- 09:15 ", words = "Two").outside("\n\n**Total:** 2 notes\n")
            .itemize()!!
        assertEquals(3, doc.segments.size)
        assertEquals("**Total:** 2 notes", (doc.segments.last() as OutsideSegment).text)
    }

    @Test
    fun an_item_without_words_keeps_its_line_as_details() {
        val doc = ItemBodyBuilder()
            .item("sys", leadIn = "**08:16** _Maya joined the group_", flags = listOf("system"))
            .outside("\n")
            .item("photo", leadIn = "**08:16** Maya: [photo]", author = maya())
            .itemize()!!
        val (system, photo) = doc.items()
        assertTrue(system.isSystem)
        assertEquals("", system.words)
        assertEquals("Maya joined the group", system.details)
        assertEquals("[photo]", photo.details)
        assertEquals("", photo.words)
    }

    @Test
    fun a_time_that_is_not_an_instant_leaves_the_item_without_one_and_removes_no_clock() {
        val doc = ItemBodyBuilder().item("m1", at = "yesterday", leadIn = "**08:16** Maya: ", words = "Hi", author = maya()).itemize()!!
        val item = doc.items().single()
        assertNull(item.at)
        assertEquals("08:16", item.details)
        assertEquals("Hi", item.words)
    }

    @Test
    fun an_offset_time_reads_as_its_instant() {
        assertEquals(Instant.parse("2026-03-02T07:16:00Z"), parseItemInstant("2026-03-02T08:16:00+01:00"))
        assertNull(parseItemInstant(""))
        assertNull(parseItemInstant(null))
    }

    @Test
    fun unknown_flags_are_carried_and_change_nothing() {
        val item = ItemBodyBuilder().item("m1", leadIn = "Maya: ", words = "Hi", flags = listOf("pinned", "edited")).itemize()!!.items().single()
        assertEquals(setOf("pinned", "edited"), item.flags)
        assertTrue(item.isEdited)
        assertFalse(item.isAutomated)
    }

    @Test
    fun an_agent_author_or_the_automated_flag_marks_the_item_automated() {
        val doc = ItemBodyBuilder()
            .item("a", leadIn = "Build bot: ", words = "Passed", author = DocumentItemAuthorView(name = "Build bot", kind = "agent"))
            .outside("\n")
            .item("b", leadIn = "Hook: ", words = "Deployed", flags = listOf("automated"))
            .itemize()!!
        assertTrue(doc.items().all { it.isAutomated })
    }

    // MARK: - Each kind of source rendering

    @Test
    fun a_quoted_line_before_a_reply_is_kept_as_the_markdown_the_source_wrote() {
        val item = ItemBodyBuilder().item(
            "m2", leadIn = "> _Jamie: see you at 9:30_\n**08:16** Maya: ", words = "Yes", author = maya(),
        ).itemize()!!.items().single()
        assertEquals("> _Jamie: see you at 9:30_", item.quotes)
        assertEquals("", item.details)
        assertEquals("Yes", item.words)
    }

    @Test
    fun a_topic_a_forward_and_a_media_placeholder_stay_visible_without_the_time_and_name() {
        val item = ItemBodyBuilder().item(
            "m3", leadIn = "**08:16** [#Travel] Maya: (forwarded from Harbor News) [voice 0:12]: ",
            words = "The ferry leaves at noon", tail = " _(edited)_ [👍 2, ❤️ 1]", author = maya(),
        ).itemize()!!.items().single()
        assertEquals("[#Travel] (forwarded from Harbor News) [voice 0:12]", item.details)
        assertEquals("The ferry leaves at noon", item.words)
        assertEquals("(edited) [👍 2, ❤️ 1]", item.trailer)
    }

    @Test
    fun a_notes_heading_keeps_where_and_how_the_note_was_taken() {
        val doc = ItemBodyBuilder()
            .item("n1", at = "2026-03-02T08:16:00.000Z", leadIn = "## 08:16\n\n", words = "Book the **studio** for Friday.")
            .outside("\n\n")
            .item("n2", at = "2026-03-02T11:45:00.000Z", leadIn = "## 17:15 · android · Riverside Estate\n\n", words = "Call the tuner.")
            .itemize()!!
        val (first, second) = doc.items()
        assertEquals("", first.details)
        assertEquals("Book the **studio** for Friday.", first.words)
        assertFalse(first.literalWords)
        // 17:15 is 11:45 UTC seen from a zone five and a half hours ahead.
        assertEquals("android · Riverside Estate", second.details)
    }

    @Test
    fun an_agent_turn_inside_a_fence_has_literal_words_and_no_fence_lines() {
        val doc = ItemBodyBuilder()
            .outside("# Planning the trip")
            .outside("\n\n")
            .item("t1", leadIn = "**08:16 · You**\n\n```text\n", words = "What's on **Friday**?\n```not a fence", tail = "\n```",
                author = DocumentItemAuthorView(name = "You", isSelf = true))
            .outside("\n\n")
            .item("t2", leadIn = "**08:16 · Agent (Omnesis)**\n\n````text\n", words = "Two things:\n```\ncode\n```", tail = "\n````",
                author = DocumentItemAuthorView(name = "Omnesis", kind = "agent"), flags = listOf("automated"))
            .outside("\n\n")
            .item("t3", leadIn = "**08:16 · You**\n\n```text\n(empty message)\n```", author = DocumentItemAuthorView(name = "You", isSelf = true))
            .itemize()!!
        val (user, agent, empty) = doc.items()
        assertTrue(user.literalWords)
        assertEquals("What's on **Friday**?\n```not a fence", user.words)
        assertEquals("", user.details)
        assertEquals("", user.trailer)
        assertTrue(agent.literalWords)
        assertEquals("Agent", agent.details)
        assertEquals("", agent.trailer)
        assertFalse(empty.literalWords)
        assertEquals("(empty message)", empty.details)
        assertEquals("", empty.words)
    }

    @Test
    fun a_call_line_keeps_everything_but_the_caller_and_the_time() {
        val doc = ItemBodyBuilder()
            .outside("# Calls — 2026-03-02\n\n**Total:** 2 calls, 6m 10s\n")
            .outside("\n")
            .item("c1", at = "2026-03-02T09:14:00.000Z", leadIn = "- 09:14 incoming mobile ← Maya Reeves (5m 02s)",
                author = DocumentItemAuthorView(name = "Maya Reeves", personId = "p-maya"))
            .outside("\n")
            .item("c2", at = "2026-03-02T10:30:00.000Z", leadIn = "- 10:30 outgoing mobile → +1 (555) 010-0142 (1m 08s)",
                author = DocumentItemAuthorView(isSelf = true), flags = listOf("fromSelf"))
            .itemize()!!
        val (incoming, outgoing) = doc.items()
        assertEquals("incoming mobile ← (5m 02s)", incoming.details)
        assertEquals("outgoing mobile → +1 (555) 010-0142 (1m 08s)", outgoing.details)
        // The separator the removed name leaves alone goes with it.
        assertEquals("Incoming Phone ← 5m 2s", cleanDecorationLine("- 09:14 Incoming Phone ← Maya Reeves, 5m 2s", "Maya Reeves", 14))
        assertEquals("# Calls — 2026-03-02\n\n**Total:** 2 calls, 6m 10s", (doc.segments.first() as OutsideSegment).text)
    }

    @Test
    fun a_comment_heading_keeps_its_verb_and_date() {
        val item = ItemBodyBuilder().item(
            "c1", at = "2026-03-02T08:16:00.000Z", leadIn = "**maya-r commented** (2026-03-02 08:16)\n",
            words = "Looks good to me.", author = DocumentItemAuthorView(name = "maya-r"),
        ).itemize()!!.items().single()
        assertEquals("commented (2026-03-02)", item.details)
        assertEquals("Looks good to me.", item.words)
    }

    // MARK: - Cleaning one line

    @Test
    fun a_line_of_only_the_name_the_time_and_punctuation_says_nothing() {
        assertEquals("", cleanDecorationLine("**08:16** Maya: ", "Maya", 16))
        assertEquals("", cleanDecorationLine("## 08:16", null, 16))
        assertEquals("", cleanDecorationLine("**8:16:02 PM · Maya**", "Maya", 16))
        assertEquals("", cleanDecorationLine("— · —", null, null))
        assertEquals("", cleanDecorationLine("   ", null, null))
        assertEquals("", cleanDecorationLine("→", null, null))
    }

    @Test
    fun only_a_clock_that_can_be_the_items_time_is_removed() {
        // A duration reads like a clock; its minutes are not the item's.
        assertEquals("[voice 0:12]", cleanDecorationLine("[voice 0:12]", null, 16))
        // One whose minutes could be the item's in some time zone is taken for the time.
        assertEquals("[voice]", cleanDecorationLine("[voice 0:31]", null, 16))
        // Only the first such clock goes.
        assertEquals("until 09:16", cleanDecorationLine("08:16 until 09:16", null, 16))
        // Without the item's time nothing is taken for it.
        assertEquals("08:16", cleanDecorationLine("**08:16**", null, null))
        // A ratio or a version is not a clock.
        assertEquals("v1.10:16:3", cleanDecorationLine("v1.10:16:3", null, 16))
    }

    @Test
    fun the_name_is_removed_only_as_a_whole_word_and_only_once() {
        assertEquals("Also Alma", cleanDecorationLine("Al: Also Alma", "Al", null))
        assertEquals("Also", cleanDecorationLine("Also Al:", "Al", null))
        assertEquals("replying to Maya", cleanDecorationLine("Maya replying to Maya", "Maya", null))
        assertEquals("山田さん", cleanDecorationLine("山田さん", "山田", null))
        assertEquals("(管理者)", cleanDecorationLine("山田 (管理者):", "山田", null))
        assertEquals("מנהלת", cleanDecorationLine("נועה לוי · מנהלת", "נועה לוי", null))
    }

    @Test
    fun emphasis_markers_go_and_underscores_inside_words_stay() {
        assertEquals("joined the group", cleanDecorationLine("_joined the group_", null, null))
        assertEquals("file_name.txt attached", cleanDecorationLine("**file_name.txt** attached", null, null))
        assertEquals("(edited)", cleanDecorationLine(" _(edited)_", null, null))
        assertEquals("👍 2", cleanDecorationLine(" 👍 2", null, null))
        assertEquals("★", cleanDecorationLine("★", null, null))
    }

    // MARK: - Replies

    @Test
    fun a_parent_in_the_same_document_resolves_to_its_item() {
        val doc = ItemBodyBuilder()
            .item("m1", leadIn = "Maya: ", words = "Lunch?", author = maya())
            .outside("\n")
            .item("m2", leadIn = "You: ", words = "Yes", parent = DocumentItemParentView(id = "m1", at = "2026-03-02T08:16:00.000Z"))
            .itemize()!!
        val reply = doc.item("m2")!!
        assertEquals(ReplyTarget.SameDocument(doc.item("m1")!!), doc.replyTarget(reply))
        assertNull(doc.replyTarget(doc.item("m1")!!))
    }

    @Test
    fun a_parent_in_another_document_resolves_to_that_document_at_the_item() {
        val doc = ItemBodyBuilder().item(
            "m2", leadIn = "You: ", words = "Yes",
            parent = DocumentItemParentView(id = "m0", documentId = "doc-0", title = "Team — 1 March", at = "2026-03-01T21:02:00.000Z"),
        ).itemize()!!
        assertEquals(
            ReplyTarget.OtherDocument("doc-0", "m0", "Team — 1 March", "2026-03-01T21:02:00.000Z"),
            doc.replyTarget(doc.item("m2")!!),
        )
    }

    @Test
    fun a_blank_title_of_another_document_reads_as_none() {
        val doc = ItemBodyBuilder().item("m2", leadIn = "You: ", words = "Yes", parent = DocumentItemParentView(id = "m0", documentId = "doc-0", title = " "))
            .itemize()!!
        assertEquals(ReplyTarget.OtherDocument("doc-0", "m0", null, null), doc.replyTarget(doc.item("m2")!!))
    }

    @Test
    fun a_parent_that_is_nowhere_or_is_the_item_itself_is_unavailable() {
        val doc = ItemBodyBuilder()
            .item("m1", leadIn = "Maya: ", words = "Lunch?", parent = DocumentItemParentView(id = "gone", at = "2026-02-27T10:00:00.000Z"))
            .outside("\n")
            .item("m2", leadIn = "You: ", words = "Yes", parent = DocumentItemParentView(id = "m2"))
            .itemize()!!
        assertEquals(ReplyTarget.Unavailable("2026-02-27T10:00:00.000Z"), doc.replyTarget(doc.item("m1")!!))
        assertEquals(ReplyTarget.Unavailable(null), doc.replyTarget(doc.item("m2")!!))
    }

    // MARK: - Parts of a split document

    private fun parts(part: Int, parts: Int, vararg stored: Int) =
        DocumentContinuationView(part = part, parts = parts, documents = stored.map { DocumentContinuationPart(id = "doc-$it", part = it) })

    @Test
    fun a_middle_part_has_both_neighbours_and_the_ends_have_one() {
        assertEquals(PartNeighbours("doc-1", "doc-3"), parts(2, 3, 1, 2, 3).neighbours())
        assertEquals(PartNeighbours(null, "doc-2"), parts(1, 3, 1, 2, 3).neighbours())
        assertEquals(PartNeighbours("doc-2", null), parts(3, 3, 1, 2, 3).neighbours())
    }

    @Test
    fun a_part_the_reader_may_not_open_or_that_is_not_stored_is_no_neighbour() {
        assertEquals(PartNeighbours(null, "doc-3"), parts(2, 3, 2, 3).neighbours())
        assertEquals(PartNeighbours(null, null), parts(2, 4, 2, 4).neighbours())
        assertEquals(PartNeighbours(null, null), parts(1, 2).neighbours())
    }

    // MARK: - Times

    @Test
    fun an_items_time_follows_the_devices_clock_and_zone() {
        val at = Instant.parse("2026-03-02T19:05:00Z")
        val utc = java.time.ZoneId.of("UTC")
        assertEquals("19:05", itemTimeFormatter(java.util.Locale.UK, use24HourClock = true, zone = utc).format(at))
        assertEquals("20:05", itemTimeFormatter(java.util.Locale.ITALY, use24HourClock = true, zone = java.time.ZoneId.of("Europe/Rome")).format(at))
        assertEquals("00:35", itemTimeFormatter(java.util.Locale.UK, use24HourClock = true, zone = java.time.ZoneId.of("Asia/Kolkata")).format(at))
        assertTrue(itemTimeFormatter(java.util.Locale.US, use24HourClock = false, zone = utc).format(at).startsWith("7:05"))
    }

    // MARK: - Size

    @Test
    fun a_day_of_two_thousand_messages_is_cut_once_with_stable_unique_keys() {
        val body = ItemBodyBuilder().outside("# Team — 2 March\n")
        repeat(2_000) { index ->
            body.outside("\n").item(
                "chat-1:$index", leadIn = "**08:16** Maya: ", words = "Message $index 🎉", author = maya(),
                parent = if (index > 0) DocumentItemParentView(id = "chat-1:${index - 1}") else null,
            )
        }
        val doc = body.itemize()!!
        assertEquals(2_001, doc.segments.size)
        assertEquals(2_001, doc.segments.map { it.key }.toSet().size)
        assertEquals(2_000, doc.itemCount)
        assertEquals(1_500, doc.indexOf("chat-1:1499"))
        assertEquals("Message 1999 🎉", doc.item("chat-1:1999")!!.words)
        assertEquals(body.itemize()!!.segments.map { it.key }, doc.segments.map { it.key })
    }
}
