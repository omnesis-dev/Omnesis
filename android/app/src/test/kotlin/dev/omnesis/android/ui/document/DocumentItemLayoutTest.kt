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
    fun an_item_whose_words_were_spoken_says_so() {
        val spoken = one(6, 11, id = "b").copy(transcribed = true)
        val doc = itemizeDocument("Hello there", listOf(one(0, 5, id = "a"), spoken))!!
        assertEquals(listOf(false, true), doc.items().map { it.isTranscribed })
    }

    @Test
    fun a_duplicate_id_falls_back() {
        assertNull(itemizeDocument("Hello there", listOf(one(0, 5), one(6, 11))))
    }

    @Test
    fun a_words_range_outside_its_item_half_declared_or_reversed_falls_back() {
        val body = "Maya: Hello there"
        assertNotNull(itemizeDocument(body, listOf(one(0, 17, 6, 17))))
        assertNull(itemizeDocument(body, listOf(one(6, 17, 0, 11))))
        assertNull(itemizeDocument(body, listOf(one(0, 11, 6, 17))))
        assertNull(itemizeDocument(body, listOf(one(0, 17, 6, null))))
        assertNull(itemizeDocument(body, listOf(one(0, 17, null, 11))))
        assertNull(itemizeDocument(body, listOf(one(0, 17, 11, 6))))
    }

    @Test
    fun an_empty_words_range_is_an_item_without_words() {
        val body = "Maya: Hello there"
        for (at in listOf(0, 8, 17)) {
            val item = itemizeDocument(body, listOf(one(0, 17, at, at)))!!.items().single()
            assertEquals("", item.words)
            assertEquals(body, item.block)
            assertFalse(item.hasByline)
        }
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

    private val self = DocumentItemAuthorView(name = "You", isSelf = true)

    @Test
    fun a_chat_day_is_cut_into_its_title_and_messages() {
        val body = ItemBodyBuilder()
            .outside("# Team — 2 March\n")
            .outside("\n").item("m1", leadIn = "**08:16** Maya: ", words = "On my way", author = maya())
            .outside("\n").item("m2", at = "2026-03-02T08:17:00.000Z", leadIn = "**08:17** You: ", words = "See you there",
                tail = " _(edited)_", author = self, flags = listOf("fromSelf", "edited"))
            .outside("\n")
        val doc = body.itemize()!!
        assertEquals(listOf("text:0", "item:m1", "item:m2"), doc.segments.map { it.key })
        assertEquals("# Team — 2 March", (doc.segments[0] as OutsideSegment).text)
        val (first, second) = doc.items()
        assertEquals("On my way", first.words)
        assertEquals("**08:16** Maya: On my way", first.block)
        assertEquals("", first.trail)
        assertTrue(first.hasByline)
        assertFalse(first.literalWords)
        assertEquals(Instant.parse("2026-03-02T08:16:00Z"), first.at)
        assertEquals("p-maya", first.author!!.personId)
        assertEquals("See you there", second.words)
        assertEquals("_(edited)_", second.trail)
        assertTrue(second.isEdited)
        assertFalse(second.mentionsSelf)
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
            "été 🇫🇷",
        )
        val body = ItemBodyBuilder().outside("# 山田 太郎 と 🎉\n")
        words.forEachIndexed { index, text ->
            body.outside("\n").item(
                "m$index", leadIn = "**08:16** 山田 🧗‍♀️: ", words = text, tail = " 👍🏽 [נועה 🎉]",
                author = DocumentItemAuthorView(name = "山田 🧗‍♀️"),
            )
        }
        val doc = body.itemize()!!
        assertEquals(words, doc.items().map { it.words })
        doc.items().forEachIndexed { index, item ->
            assertEquals("👍🏽 [נועה 🎉]", item.trail)
            assertEquals("**08:16** 山田 🧗‍♀️: ${words[index]} 👍🏽 [נועה 🎉]", item.block)
            assertTrue(item.hasByline)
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
    fun a_time_that_is_not_an_instant_leaves_the_item_without_one_and_its_text_whole() {
        val item = ItemBodyBuilder().item("m1", at = "yesterday", leadIn = "**08:16** Maya: ", words = "Hi", author = maya()).itemize()!!.items().single()
        assertNull(item.at)
        assertEquals("Hi", item.words)
        assertEquals("**08:16** Maya: Hi", item.block)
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

    // MARK: - A byline over the words, or the whole block

    @Test
    fun an_item_with_an_author_and_words_is_a_byline_over_exactly_its_words() {
        val authors = listOf(
            maya(),
            self,
            DocumentItemAuthorView(isSelf = true),
            DocumentItemAuthorView(name = "+1 (555) 010-0142"),
            DocumentItemAuthorView(personId = "p-jamie", personName = "Jamie Lopez"),
            DocumentItemAuthorView(name = "Room bot", kind = "agent"),
            // An author the gateway resolved no name for still gets a row of its own.
            DocumentItemAuthorView(personId = "p-x"),
        )
        for (author in authors) {
            val item = ItemBodyBuilder().item(
                "m1", leadIn = "> _Jamie: see you at 9:30_\n**08:16** [#Travel] Maya: (forwarded from Harbor News) [voice 0:16]: ",
                words = "The ferry leaves at 08:16, Maya said", tail = " _(edited)_ [👍 2, ❤️ 1]\n", author = author,
            ).itemize()!!.items().single()
            assertTrue("$author", item.hasByline)
            assertTrue(item.wordsStartInline)
            // The words keep a name and a clock that also stand in the lead.
            assertEquals("The ferry leaves at 08:16, Maya said", item.words)
            assertEquals("_(edited)_ [👍 2, ❤️ 1]", item.trail)
        }
    }

    @Test
    fun an_item_without_an_author_is_its_whole_block() {
        val item = ItemBodyBuilder().outside("\n\n")
            .item("m1", leadIn = "**08:16** Hook: ", words = "Deployed build 42", tail = " _(edited)_", author = null)
            .outside("\n").itemize()!!.items().single()
        assertFalse(item.hasByline)
        assertEquals("**08:16** Hook: Deployed build 42 _(edited)_", item.block)
    }

    @Test
    fun words_that_start_partway_through_a_line_are_marked_as_running_text() {
        val doc = ItemBodyBuilder()
            .item("first", leadIn = "", words = "# At the very start", author = maya())
            .outside("\n")
            .item("inline", leadIn = "**08:16** Maya: ", words = "# not a heading\n- a list", author = maya())
            .outside("\n")
            .item("own-line", leadIn = "## 08:16\n\n", words = "- a real list", author = maya())
            .itemize()!!
        val (first, inline, ownLine) = doc.items()
        assertFalse(first.wordsStartInline)
        assertTrue(inline.wordsStartInline)
        assertEquals("# not a heading\n- a list", inline.words)
        assertFalse(ownLine.wordsStartInline)
    }

    @Test
    fun an_item_without_words_is_its_whole_block_whoever_wrote_it() {
        val doc = ItemBodyBuilder()
            .item("sys", leadIn = "**08:16** _Maya joined the group_", flags = listOf("system"))
            .outside("\n")
            .item("photo", leadIn = "> _Jamie: lunch?_\n**08:16** Maya: [photo]", author = maya())
            .outside("\n")
            .item("call", at = "2026-03-02T09:14:00.000Z", leadIn = "- 09:14 Incoming Phone ← Maya Reeves, 5m 2s", author = maya())
            .outside("\n")
            .item("placed", leadIn = "- 10:30 Outgoing Phone → +1 (555) 010-0142, 1m 8s", author = DocumentItemAuthorView(isSelf = true), flags = listOf("fromSelf"))
            .itemize()!!
        val (system, photo, call, placed) = doc.items()
        assertEquals("**08:16** _Maya joined the group_", system.block)
        assertEquals("> _Jamie: lunch?_\n**08:16** Maya: [photo]", photo.block)
        assertEquals("- 09:14 Incoming Phone ← Maya Reeves, 5m 2s", call.block)
        assertEquals("- 10:30 Outgoing Phone → +1 (555) 010-0142, 1m 8s", placed.block)
        doc.items().forEach {
            assertFalse(it.id, it.hasByline)
            assertEquals("", it.words)
            assertEquals("", it.trail)
        }
    }

    @Test
    fun a_trail_of_only_space_is_no_trail() {
        val item = ItemBodyBuilder().item("m1", leadIn = "Maya: ", words = "Hi", tail = " \n\t\n", author = maya()).itemize()!!.items().single()
        assertEquals("", item.trail)
    }

    @Test
    fun words_between_an_opening_and_a_closing_fence_line_are_literal_and_the_closing_line_is_no_trail() {
        val doc = ItemBodyBuilder()
            .outside("# Planning the trip")
            .outside("\n\n")
            .item("t1", leadIn = "**08:16 · You**\n\n```text\n", words = "What's on **Friday**?\n```not a fence", tail = "\n```", author = self)
            .outside("\n\n")
            .item("t2", leadIn = "**08:16 · Agent (Omnesis)**\n\n````text\n", words = "Two things:\n```\ncode\n```", tail = "\n````  \n_(regenerated)_",
                author = DocumentItemAuthorView(name = "Omnesis", kind = "agent"), flags = listOf("automated"))
            .outside("\n\n")
            .item("t3", leadIn = "~~~\n", words = "tilde", tail = "\n~~~~\n", author = self)
            .itemize()!!
        val (user, agent, tilde) = doc.items()
        assertTrue(user.literalWords)
        assertEquals("What's on **Friday**?\n```not a fence", user.words)
        assertEquals("", user.trail)
        assertTrue(agent.literalWords)
        assertEquals("Two things:\n```\ncode\n```", agent.words)
        assertEquals("_(regenerated)_", agent.trail)
        assertTrue(tilde.literalWords)
        assertEquals("", tilde.trail)
    }

    @Test
    fun a_fence_that_does_not_open_just_before_the_words_and_close_just_after_changes_nothing() {
        val cases = listOf(
            // Opened and closed before the words.
            Triple("```\nlog\n```\nMaya: ", "\n```\nnot closed", "```\nnot closed"),
            // Opened, never closed.
            Triple("```text\n", " _(edited)_", "_(edited)_"),
            // Closed by a shorter fence, or by the other kind.
            Triple("````text\n", "\n```", "```"),
            Triple("```text\n", "\n~~~", "~~~"),
            // Something stands between the words and the closing line.
            Triple("```text\n", " 👍\n```", "👍\n```"),
            // The opening line is not the last line of the lead.
            Triple("```text\nMaya: ", "\n```", "```"),
        )
        for ((lead, tail, trail) in cases) {
            val item = ItemBodyBuilder().item("m1", leadIn = lead, words = "see above", tail = tail, author = maya()).itemize()!!.items().single()
            assertFalse(lead, item.literalWords)
            assertEquals(lead, trail, item.trail)
        }
        // An item without words has nothing to be literal.
        val empty = ItemBodyBuilder().item("m2", leadIn = "**08:16 · You**\n\n```text\n(empty message)\n```", author = self).itemize()!!.items().single()
        assertFalse(empty.literalWords)
        assertEquals("**08:16 · You**\n\n```text\n(empty message)\n```", empty.block)
    }

    @Test
    fun an_excerpt_is_one_line_and_never_ends_inside_a_character() {
        val short = ItemBodyBuilder().item("m1", leadIn = "Maya: ", words = "Lunch\n\n  at   noon?", author = maya()).itemize()!!.items().single()
        assertEquals("Lunch at noon?", short.excerpt())
        val long = ItemBodyBuilder().item("m2", leadIn = "Maya: ", words = "ab🎉" + "c".repeat(40), author = maya()).itemize()!!.items().single()
        assertEquals("ab🎉…", long.excerpt(maxChars = 4))
        assertEquals("ab…", long.excerpt(maxChars = 3))
        val call = ItemBodyBuilder().item("c1", leadIn = "- 09:14 Incoming Phone ← Maya Reeves, 5m 2s").itemize()!!.items().single()
        assertEquals("- 09:14 Incoming Phone ← Maya Reeves, 5m 2s", call.excerpt())
    }

    // MARK: - Replies

    @Test
    fun a_parent_in_the_same_document_resolves_to_its_item() {
        val doc = ItemBodyBuilder()
            .item("m1", leadIn = "Maya: ", words = "Lunch?", author = maya())
            .outside("\n")
            .item("m2", leadIn = "You: ", words = "Yes", parent = DocumentItemParentView(id = "m1", at = "2026-03-02T08:16:00.000Z", authorName = "Maya"))
            .outside("\n")
            .item("m3", leadIn = "You: ", words = "At noon", parent = DocumentItemParentView(id = "m1"))
            .itemize()!!
        assertEquals(ReplyTarget.SameDocument(doc.item("m1")!!, "Maya"), doc.replyTarget(doc.item("m2")!!))
        assertEquals(ReplyTarget.SameDocument(doc.item("m1")!!, null), doc.replyTarget(doc.item("m3")!!))
        assertNull(doc.replyTarget(doc.item("m1")!!))
    }

    @Test
    fun a_parent_in_another_document_resolves_to_that_document_at_the_item() {
        val doc = ItemBodyBuilder().item(
            "m2", leadIn = "You: ", words = "Yes",
            parent = DocumentItemParentView(id = "m0", documentId = "doc-0", title = "Team — 1 March", at = "2026-03-01T21:02:00.000Z", authorName = "Jamie Lopez"),
        ).itemize()!!
        assertEquals(ReplyTarget.OtherDocument("doc-0", "m0", "Team — 1 March", "Jamie Lopez"), doc.replyTarget(doc.item("m2")!!))
    }

    @Test
    fun a_blank_title_or_author_of_another_document_reads_as_none() {
        val doc = ItemBodyBuilder()
            .item("m2", leadIn = "You: ", words = "Yes", parent = DocumentItemParentView(id = "m0", documentId = "doc-0", title = " ", authorName = ""))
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
        assertEquals(ReplyTarget.Unavailable, doc.replyTarget(doc.item("m1")!!))
        assertEquals(ReplyTarget.Unavailable, doc.replyTarget(doc.item("m2")!!))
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

    private val utc = java.time.ZoneId.of("UTC")

    @Test
    fun an_items_time_follows_the_devices_clock_and_zone() {
        val at = Instant.parse("2026-03-02T19:05:00Z")
        assertEquals("19:05", itemTimeFormatter(java.util.Locale.UK, use24HourClock = true, zone = utc).format(at))
        assertEquals("20:05", itemTimeFormatter(java.util.Locale.ITALY, use24HourClock = true, zone = java.time.ZoneId.of("Europe/Rome")).format(at))
        assertEquals("00:35", itemTimeFormatter(java.util.Locale.UK, use24HourClock = true, zone = java.time.ZoneId.of("Asia/Kolkata")).format(at))
        assertTrue(itemTimeFormatter(java.util.Locale.US, use24HourClock = false, zone = utc).format(at).startsWith("7:05"))
    }

    @Test
    fun an_items_date_follows_the_devices_locale_and_zone() {
        val at = Instant.parse("2026-03-02T23:30:00Z")
        assertEquals("Mar 2", itemDateFormatter("MMM d", java.util.Locale.US, utc).format(at))
        assertEquals("3 mar", itemDateFormatter("d MMM", java.util.Locale.ITALY, java.time.ZoneId.of("Europe/Rome")).format(at))
        assertEquals("Mar 3, 2026", itemDateFormatter("MMM d, y", java.util.Locale.US, java.time.ZoneId.of("Asia/Kolkata")).format(at))
    }

    private fun day(vararg times: String) = ItemBodyBuilder().also { body ->
        times.forEachIndexed { index, at -> body.item("m$index", at = at, leadIn = "Maya: ", words = "Message $index", author = maya()).outside("\n") }
    }.itemize()!!

    @Test
    fun items_of_one_day_state_no_date() {
        val doc = day("2026-03-02T00:00:00Z", "2026-03-02T12:00:00Z", "2026-03-02T23:59:59Z")
        assertEquals(ItemDates(emptySet(), withYear = false), doc.itemDates(utc))
    }

    @Test
    fun items_of_several_days_all_state_their_date() {
        val doc = day("2026-03-02T08:00:00Z", "2026-03-02T09:00:00Z", "2026-03-03T08:00:00Z")
        assertEquals(ItemDates(setOf("m0", "m1", "m2"), withYear = false), doc.itemDates(utc))
    }

    @Test
    fun the_day_is_the_devices_not_the_gateways() {
        // One UTC day that is two days in Kolkata, and two UTC days that are one day in Honolulu.
        val oneUtcDay = day("2026-03-02T08:00:00Z", "2026-03-02T19:00:00Z")
        assertEquals(emptySet<String>(), oneUtcDay.itemDates(utc).dated)
        assertEquals(setOf("m0", "m1"), oneUtcDay.itemDates(java.time.ZoneId.of("Asia/Kolkata")).dated)
        val twoUtcDays = day("2026-03-02T22:00:00Z", "2026-03-03T03:00:00Z")
        assertEquals(setOf("m0", "m1"), twoUtcDays.itemDates(utc).dated)
        assertEquals(emptySet<String>(), twoUtcDays.itemDates(java.time.ZoneId.of("Pacific/Honolulu")).dated)
    }

    @Test
    fun items_of_several_years_state_the_year_and_an_item_without_a_time_states_nothing() {
        val doc = day("2025-12-31T23:00:00Z", "not a time", "2026-01-01T01:00:00Z")
        assertEquals(ItemDates(setOf("m0", "m2"), withYear = true), doc.itemDates(utc))
        assertEquals(ItemDates(emptySet(), withYear = false), day("not a time").itemDates(utc))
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
