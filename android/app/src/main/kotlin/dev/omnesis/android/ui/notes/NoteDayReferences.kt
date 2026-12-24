// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.notes

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.NotesProvenanceDto
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.coroutines.delay

internal enum class NoteReferenceOrigin(val label: Int) {
    DateMention(R.string.notes_reference_date_mention),
    AgentInterpretation(R.string.notes_reference_interpretation),
    OpenLoop(R.string.notes_reference_open_loop),
}

/** One line under a day's notes. */
internal data class NoteReferenceRow(
    val id: String,
    val label: String,
    val origin: NoteReferenceOrigin,
    val kind: String? = null,
    /** ISO 8601. */
    val start: String? = null,
    val status: String? = null,
)

/** Dates first, then what the Brain made of them, which shows only while the Brain is on. */
internal fun NotesProvenanceDto.rows(showsBrain: Boolean): List<NoteReferenceRow> {
    val dates = mentions.map {
        NoteReferenceRow(it.id, it.label, NoteReferenceOrigin.DateMention, it.kind?.ifBlank { null }, it.start)
    }
    if (!showsBrain) return dates
    return dates +
        annotations.map {
            NoteReferenceRow(it.id, it.label, NoteReferenceOrigin.AgentInterpretation, it.kind?.ifBlank { null }, it.start)
        } +
        loops.map { NoteReferenceRow(it.id, it.title, NoteReferenceOrigin.OpenLoop, status = it.status?.ifBlank { null }) }
}

internal fun noteReferenceDate(start: String, locale: Locale, zone: ZoneId): String? = runCatching {
    DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).format(Instant.parse(start).atZone(zone))
}.getOrNull()

/** The words for a kind of date, or null for one this build has none for. */
internal fun noteReferenceKind(kind: String): Int? = when (kind) {
    "visit" -> R.string.notes_reference_visit
    "calendar_event" -> R.string.notes_reference_calendar
    "event" -> R.string.notes_reference_event
    "deadline" -> R.string.notes_reference_deadline
    "reminder" -> R.string.notes_reference_reminder
    "expiry" -> R.string.notes_reference_expires
    "appointment" -> R.string.notes_reference_appointment
    "episode", "episodic" -> R.string.notes_reference_activity
    else -> null
}

/** "Related to this day": the dates a day's notes mention. Absent when they mention none. */
@Composable
internal fun NoteDayReferences(
    day: String,
    references: NotesProvenanceDto,
    showsBrain: Boolean,
    refresh: suspend (String) -> Unit,
    startOpen: Boolean = false,
) {
    val rows = references.rows(showsBrain)
    if (rows.isEmpty()) return
    val c = OmTheme.colors
    var open by rememberSaveable(day) { mutableStateOf(startOpen) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    if (open) {
        LaunchedEffect(day, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) {
                    delay(REFRESH_MS)
                    refresh(day)
                }
            }
        }
    }
    Column {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .clickable(role = Role.Button) { open = !open }
                .semantics {
                    if (open) collapse { open = false; true } else expand { open = true; true }
                }
                .testTag("notes.references.$day"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(stringResource(R.string.notes_references), fontSize = 13.sp, fontWeight = FontWeight.Medium, color = c.accent)
            Text(rows.size.toString(), fontSize = 13.sp, color = c.textMuted, modifier = Modifier.weight(1f))
            Icon(
                if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp),
            )
        }
        if (open) {
            rows.forEach { ReferenceRow(it) }
        }
    }
}

@Composable
private fun ReferenceRow(row: NoteReferenceRow) {
    val c = OmTheme.colors
    val kind = row.kind?.let { kind -> noteReferenceKind(kind)?.let { stringResource(it) } ?: kind }
    val date = row.start?.let { noteReferenceDate(it, LocalConfiguration.current.locales[0], ZoneId.systemDefault()) }
    HorizontalDivider(thickness = 1.dp, color = c.borderLight)
    Row(
        Modifier.fillMaxWidth().padding(vertical = 10.dp).semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(row.label, fontSize = 13.sp, color = c.textPrimary)
            Text(listOfNotNull(stringResource(row.origin.label), kind).joinToString(" · "), fontSize = 11.sp, color = c.textMuted)
        }
        (date ?: row.status)?.let { Text(it, fontSize = 12.sp, color = c.textSecondary) }
    }
}

private const val REFRESH_MS = 30_000L
