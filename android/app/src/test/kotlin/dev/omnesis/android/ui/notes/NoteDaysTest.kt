// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.notes

import dev.omnesis.android.transport.dto.NoteEntryDto
import dev.omnesis.android.transport.dto.NoteLoopDto
import dev.omnesis.android.transport.dto.NoteMomentDto
import dev.omnesis.android.transport.dto.NotesProvenanceDto
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NoteDaysTest {
    private fun note(id: String, day: String) =
        NoteEntryDto(id, day, "${day}T10:00:00Z", "${day}T10:00:00Z", "Water the balcony plants")

    private val entries = listOf(note("1", "2026-07-13"), note("2", "2026-07-13"), note("3", "2026-07-12"))

    @Test
    fun only_the_last_day_can_be_missing_notes_while_older_pages_remain() {
        val days = noteDays(entries, hasMore = true)
        assertEquals(listOf("2026-07-13", "2026-07-12"), days.map { it.day })
        assertEquals(listOf(2, 1), days.map { it.notes.size })
        assertEquals(listOf(false, true), days.map { it.partial })
        assertEquals(listOf(false, false), noteDays(entries, hasMore = false).map { it.partial })
        assertEquals(emptyList<NoteDay>(), noteDays(emptyList(), hasMore = true))
    }

    @Test
    fun the_last_two_days_have_their_own_words() {
        val today = LocalDate.parse("2026-03-01")
        assertEquals(RecentDay.Today, recentDay("2026-03-01", today))
        assertEquals(RecentDay.Yesterday, recentDay("2026-02-28", today))
        assertNull(recentDay("2026-02-27", today))
    }

    @Test
    fun a_days_revision_follows_its_notes() {
        val (first, second) = noteDays(entries, hasMore = true)
        assertEquals(first.revision, noteDays(entries, hasMore = false).first().revision)
        assertNotEquals(first.revision, noteDays(entries.drop(1), hasMore = false).first().revision)
        assertNotEquals(second.revision, second.copy(notes = second.notes.map { it.copy(updatedAt = "2026-07-14T10:00:00Z") }).revision)
    }

    @Test
    fun what_the_brain_made_of_a_day_shows_only_while_it_is_on() {
        val references = NotesProvenanceDto(
            documentId = "doc-1",
            mentions = listOf(NoteMomentDto("m1", "Entry form due", "deadline", "2026-06-20T00:00:00.000Z")),
            annotations = listOf(NoteMomentDto("a1", "Workshop", "a-new-kind")),
            loops = listOf(NoteLoopDto("l1", "Reserve a room", "open")),
        )
        assertEquals(listOf("m1"), references.rows(showsBrain = false).map { it.id })
        val all = references.rows(showsBrain = true)
        assertEquals(NoteReferenceOrigin.entries, all.map { it.origin })
        assertEquals(listOf(null, null, "open"), all.map { it.status })
        assertNull(noteReferenceKind("a-new-kind"))
        assertEquals("Jun 20, 2026", noteReferenceDate("2026-06-20T00:00:00.000Z", Locale.US, ZoneOffset.UTC))
        assertNull(noteReferenceDate("soon", Locale.US, ZoneOffset.UTC))
    }
}
