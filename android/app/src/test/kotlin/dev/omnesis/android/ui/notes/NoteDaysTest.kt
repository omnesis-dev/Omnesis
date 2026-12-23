// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.notes

import dev.omnesis.android.transport.dto.NoteEntryDto
import java.time.LocalDate
import org.junit.Assert.assertEquals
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
}
