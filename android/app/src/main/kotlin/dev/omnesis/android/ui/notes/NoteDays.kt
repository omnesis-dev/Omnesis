// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.notes

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.NoteEntryDto
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** One day's loaded notes. */
internal data class NoteDay(
    val day: String,
    val notes: List<NoteEntryDto>,
    /** Whether older pages may hold more of this day's notes than are loaded. */
    val partial: Boolean,
) {
    /** Changes when a note of the day is added, removed, edited or transcribed. */
    val revision: List<String> get() = notes.map { listOf(it.id, it.updatedAt, it.transcription.orEmpty()).joinToString(" ") }
}

/** The loaded history by the day each note belongs to, in the order the days first appear. */
internal fun noteDays(entries: List<NoteEntryDto>, hasMore: Boolean): List<NoteDay> {
    val days = entries.groupBy { it.day }.entries.toList()
    return days.mapIndexed { index, (day, notes) ->
        NoteDay(day, notes, partial = hasMore && index == days.lastIndex)
    }
}

internal enum class RecentDay { Today, Yesterday }

internal fun recentDay(day: String, today: LocalDate): RecentDay? = when (day) {
    today.toString() -> RecentDay.Today
    today.minusDays(1).toString() -> RecentDay.Yesterday
    else -> null
}

private fun fullDay(day: String, locale: Locale): String = runCatching {
    LocalDate.parse(day).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL).withLocale(locale))
}.getOrDefault(day)

@Composable
internal fun NoteDayHeader(day: NoteDay, today: LocalDate, combinedNoteId: String?, onOpenDocument: (String) -> Unit) {
    val c = OmTheme.colors
    val date = fullDay(day.day, LocalConfiguration.current.locales[0])
    val recent = when (recentDay(day.day, today)) {
        RecentDay.Today -> stringResource(R.string.notes_day_today)
        RecentDay.Yesterday -> stringResource(R.string.notes_day_yesterday)
        null -> null
    }
    val count = pluralStringResource(
        if (day.partial) R.plurals.notes_day_count_partial else R.plurals.notes_day_count,
        day.notes.size,
        day.notes.size,
    )
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("notes.day.${day.day}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f).semantics { heading() }) {
            Text(recent ?: date, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = c.textPrimary)
            Text(listOfNotNull(date.takeIf { recent != null }, count).joinToString(" · "),
                fontSize = 12.sp, color = c.textSecondary)
        }
        combinedNoteId?.let { id ->
            Box(
                Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { onOpenDocument(id) }
                    .testTag("notes.combined.${day.day}").padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(stringResource(R.string.notes_view_combined), fontSize = 13.sp, color = c.accent)
            }
        }
    }
}
