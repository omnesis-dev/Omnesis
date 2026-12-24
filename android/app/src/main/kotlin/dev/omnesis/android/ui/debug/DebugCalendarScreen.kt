// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.debug.CalendarEntry
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import kotlin.math.roundToInt

@Composable
internal fun DebugCalendarScreen(nav: DebugNav, vm: DebugCalendarViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.start() }
    DebugCalendarContent(
        state, vm.catalog, nav,
        CalendarActions(vm::refresh, vm::setZoom, vm::goTo, vm::shift, vm::goToToday, vm::setOrigin, vm::open),
    )
    state.open?.let { CalendarEntrySheet(it, vm.catalog, nav, onOpenRelated = vm::open, onClose = vm::close) }
}

internal class CalendarActions(
    val refresh: () -> Unit = {},
    val zoom: (CalendarZoom) -> Unit = {},
    val goTo: (LocalDate) -> Unit = {},
    val shift: (Long) -> Unit = {},
    val today: () -> Unit = {},
    val origin: (String?) -> Unit = {},
    val open: (CalendarEntry) -> Unit = {},
)

@Composable
internal fun DebugCalendarContent(state: DebugCalendarState, catalog: SourceCatalog, nav: DebugNav, actions: CalendarActions) {
    val zone = LocalDebugZone.current
    DebugPage(
        stringResource(R.string.debug_calendar),
        state.load,
        "load the calendar",
        nav,
        actions.refresh,
        header = {
            item {
                Choices(
                    listOf(
                        CalendarZoom.Day to stringResource(R.string.debug_day),
                        CalendarZoom.Week to stringResource(R.string.debug_week),
                        CalendarZoom.Month to stringResource(R.string.debug_month),
                        CalendarZoom.Upcoming to stringResource(R.string.debug_upcoming),
                    ),
                    state.zoom,
                    actions.zoom,
                )
            }
            if (state.zoom != CalendarZoom.Upcoming) item { PeriodBar(state, actions) }
            item {
                Choices(
                    listOf(
                        null to stringResource(R.string.debug_origin_all),
                        "projection" to stringResource(R.string.debug_origin_source),
                        "annotation" to stringResource(R.string.debug_origin_agent),
                        "mention" to stringResource(R.string.debug_origin_mentions),
                    ),
                    state.origin,
                    actions.origin,
                )
            }
        },
    ) { window ->
        val entries = state.entries
        if (window.capped) item { Notice(stringResource(R.string.debug_calendar_capped, window.entries.size.toString()), OmTheme.colors.warning) }
        if (state.zoom == CalendarZoom.Upcoming) {
            upcoming(entries, catalog, actions.open)
        } else {
            val days = state.days
            val banners = entries.filter { it.isBanner && it.overlaps(days, zone) }
            if (banners.isNotEmpty()) item(key = "banners") { BannerCard(banners, catalog, actions.open) }
            val byDay = days.associateWith { day -> entries.filter { day in it.days(zone) } }
            when {
                state.zoom == CalendarZoom.Month -> item(key = "month") { MonthGrid(state, byDay, actions.goTo) }
                byDay.values.all { it.isEmpty() } && banners.isEmpty() ->
                    item { EmptyNote(stringResource(R.string.debug_calendar_empty)) }
                else -> days.filter { byDay.getValue(it).isNotEmpty() }.forEach { day ->
                    item(key = day.toString()) { DayCard(day, day == state.today, byDay.getValue(day), catalog, actions.open) }
                }
            }
        }
        if (window.mentionsHidden) item { Secondary(stringResource(R.string.debug_mentions_hidden)) }
    }
}

@Composable
private fun PeriodBar(state: DebugCalendarState, actions: CalendarActions) {
    val locale = currentLocale()
    val days = state.days
    val label = when (state.zoom) {
        CalendarZoom.Day -> formatDay(state.anchor, locale, FormatStyle.FULL)
        CalendarZoom.Month -> state.anchor.month.getDisplayName(TextStyle.FULL_STANDALONE, locale)
            .replaceFirstChar { it.titlecase(locale) } + " " + state.anchor.year
        else -> formatDay(days.first(), locale) + " – " + formatDay(days.last(), locale)
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { actions.shift(-1) }) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(R.string.debug_previous))
        }
        Text(
            label,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = OmTheme.colors.textPrimary,
            textAlign = TextAlign.Center,
            modifier = Modifier.weight(1f),
        )
        IconButton(onClick = { actions.shift(1) }) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.debug_next))
        }
        TextButton(onClick = actions.today, enabled = state.today !in days) { Text(stringResource(R.string.debug_today)) }
    }
}

@Composable
private fun DayCard(day: LocalDate, today: Boolean, entries: List<CalendarEntry>, catalog: SourceCatalog, onOpen: (CalendarEntry) -> Unit) {
    val groups = groupDay(entries)
    val locale = currentLocale()
    DebugCard {
        CardTitle(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "EEEEdMMMM"), locale).format(day)) {
            if (today) TonePill(stringResource(R.string.debug_today), Tone.Active)
        }
        EntryGroup(stringResource(R.string.debug_group_timed), groups.timed, catalog, onOpen)
        EntryGroup(stringResource(R.string.debug_group_all_day), groups.allDay, catalog, onOpen)
        EntryGroup(stringResource(R.string.debug_group_activity), groups.activity, catalog, onOpen)
        Mentions(groups.mentions, catalog, onOpen)
    }
}

@Composable
private fun EntryGroup(label: String, entries: List<CalendarEntry>, catalog: SourceCatalog, onOpen: (CalendarEntry) -> Unit) {
    if (entries.isEmpty()) return
    Secondary(label)
    entries.forEach { EntryRow(it, catalog, onOpen) }
}

@Composable
private fun EntryRow(entry: CalendarEntry, catalog: SourceCatalog, onOpen: (CalendarEntry) -> Unit, showDate: Boolean = false) {
    val zone = LocalDebugZone.current
    val locale = currentLocale()
    val details = listOfNotNull(
        if (showDate) formatDay(if (entry.isMomentWindow) entry.endMs else entry.start, zone, locale) else null,
        entry.clockText(),
        kindLabel(entry.kind),
    )
    Row(
        Modifier.fillMaxWidth().clickable { onOpen(entry) }.heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Box(Modifier.size(width = 3.dp, height = 32.dp).clip(RoundedCornerShape(2.dp)).background(kindColor(entry.kind)))
        Column(Modifier.weight(1f)) {
            Body(if (entry.origin == "mention") "“${entry.mention?.text ?: entry.label}”" else entry.label)
            Secondary(details.joinToString(" · "))
        }
        entry.sourceId?.let { SourceIcon(catalog.iconModel(it), size = 18.dp) }
    }
}

/** Dates found in text, folded away and gathered under the document they were written in. */
@Composable
private fun Mentions(entries: List<CalendarEntry>, catalog: SourceCatalog, onOpen: (CalendarEntry) -> Unit, showDate: Boolean = false) {
    if (entries.isEmpty()) return
    val deadlines = entries.count { it.kind == "deadline" }
    Disclosure("${stringResource(R.string.debug_group_mentions)} · ${numberText(entries.size)}") {
        Secondary(stringResource(R.string.debug_mentions_hint))
        if (deadlines > 0) TonePill(stringResource(R.string.debug_possible_deadlines_n, deadlines.toString()), Tone.Warn)
        entries.groupBy { it.mention?.documentId ?: it.id }.values.forEach { group ->
            Secondary(group.first().label, maxLines = 2, color = OmTheme.colors.textPrimary)
            group.forEach { EntryRow(it, catalog, onOpen, showDate) }
        }
    }
}

@Composable
private fun BannerCard(entries: List<CalendarEntry>, catalog: SourceCatalog, onOpen: (CalendarEntry) -> Unit) {
    val (mentions, facts) = entries.partition { it.origin == "mention" }
    DebugCard {
        CardTitle(stringResource(R.string.debug_group_spanning))
        facts.take(MAX_BANNERS).forEach { EntryRow(it, catalog, onOpen, showDate = true) }
        if (facts.size > MAX_BANNERS) {
            Disclosure("+${numberText(facts.size - MAX_BANNERS)}") {
                facts.drop(MAX_BANNERS).forEach { EntryRow(it, catalog, onOpen, showDate = true) }
            }
        }
        Mentions(mentions, catalog, onOpen, showDate = true)
    }
}

private fun LazyListScope.upcoming(entries: List<CalendarEntry>, catalog: SourceCatalog, onOpen: (CalendarEntry) -> Unit) {
    val (mentions, facts) = entries.sortedBy { if (it.isMomentWindow) it.endMs else it.start }.partition { it.origin == "mention" }
    if (entries.isEmpty()) item { EmptyNote(stringResource(R.string.debug_calendar_empty)) }
    if (facts.isNotEmpty()) item { DebugCard { facts.forEach { EntryRow(it, catalog, onOpen, showDate = true) } } }
    if (mentions.isNotEmpty()) item { DebugCard { Mentions(mentions, catalog, onOpen, showDate = true) } }
}

/** Six weeks of days, each with a dot per fact. A day opens in the Day view. */
@Composable
private fun MonthGrid(state: DebugCalendarState, byDay: Map<LocalDate, List<CalendarEntry>>, onSelect: (LocalDate) -> Unit) {
    val c = OmTheme.colors
    val locale = currentLocale()
    DebugCard {
        Row(Modifier.fillMaxWidth()) {
            state.days.take(7).forEach {
                Text(
                    it.dayOfWeek.getDisplayName(TextStyle.SHORT, locale),
                    style = MaterialTheme.typography.labelSmall,
                    color = c.textSecondary,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.weight(1f),
                )
            }
        }
        state.days.chunked(7).forEach { week ->
            Row(Modifier.fillMaxWidth()) {
                week.forEach { day ->
                    val (mentions, facts) = byDay.getValue(day).partition { it.origin == "mention" }
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).clickable { onSelect(day) }.heightIn(min = 52.dp).padding(vertical = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            numberText(day.dayOfMonth),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (day == state.today) FontWeight.Bold else null,
                            color = when {
                                day == state.today -> c.accent
                                day.month != state.anchor.month -> c.textMuted
                                else -> c.textPrimary
                            },
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                            facts.take(3).forEach { Box(Modifier.size(6.dp).clip(CircleShape).background(kindColor(it.kind))) }
                        }
                        val more = (facts.size - 3).coerceAtLeast(0) + mentions.size
                        val moreText = "+${numberText(more)}"
                        if (more > 0) Text(moreText, style = MaterialTheme.typography.labelSmall, color = c.textMuted)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CalendarEntrySheet(
    open: CalendarEntryDetail,
    catalog: SourceCatalog,
    nav: DebugNav,
    onOpenRelated: (CalendarEntry) -> Unit,
    onClose: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onClose, containerColor = OmTheme.colors.bgPrimary) {
        CalendarEntryBody(open, catalog, nav, onOpenRelated)
    }
}

@Composable
internal fun CalendarEntryBody(open: CalendarEntryDetail, catalog: SourceCatalog, nav: DebugNav, onOpenRelated: (CalendarEntry) -> Unit) {
    val entry = open.entry
    val zone = LocalDebugZone.current
    val locale = currentLocale()
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = OmSpacing.lg).navigationBarsPadding().padding(bottom = OmSpacing.xl),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(entry.label, style = MaterialTheme.typography.titleMedium, color = OmTheme.colors.textPrimary)
        val from = formatDay(entry.start, zone, locale)
        val to = formatDay(entry.endMs, zone, locale)
        val date = if (entry.precision == "range" && from != to) "$from – $to" else from
        Fact(stringResource(R.string.debug_when), listOfNotNull(date, entry.clockText()).joinToString(", "))
        Fact(stringResource(R.string.debug_kind), kindLabel(entry.kind))
        Fact(stringResource(R.string.debug_precision), precisionLabel(entry.precision))
        Fact(stringResource(R.string.debug_origin_source), originLabel(entry.origin))
        entry.sourceId?.let { Fact(stringResource(R.string.debug_source), catalog.label(it)) }
        entry.annotation?.confidence?.let { Secondary(stringResource(R.string.debug_confidence_n, (it * 100).roundToInt().toString())) }
        entry.annotation?.rationale?.takeIf { it.isNotBlank() && it != entry.label }?.let { Body(it) }
        entry.mention?.text?.let {
            SectionTitle(stringResource(R.string.debug_supporting_text))
            Quote(it)
        }
        if (entry.mention?.relative == true) Secondary(stringResource(R.string.debug_relative_note))
        SectionTitle(stringResource(R.string.debug_supporting_docs))
        if (entry.documentIds.isEmpty()) Secondary(stringResource(R.string.debug_no_supporting_doc))
        entry.documentIds.forEach { id ->
            DebugCard(onClick = { nav.openDocument(id) }) {
                CardTitle(open.titles[id] ?: stringResource(R.string.debug_open_document), chevron = true)
                open.detail?.evidence.orEmpty().filter { it.documentId == id }.mapNotNull { it.quote }.forEach { Quote(it) }
            }
        }
        if (open.related.isNotEmpty()) {
            SectionTitle(stringResource(R.string.debug_related_entries))
            open.related.forEach { EntryRow(it, catalog, onOpenRelated, showDate = true) }
        }
    }
}

@Composable
internal fun Quote(text: String) = Secondary("“${text.trim()}”")

/** The hours an entry covers, or null when it covers whole days. */
@Composable
private fun CalendarEntry.clockText(): String? {
    if (allDay || start <= 0) return null
    val zone = LocalDebugZone.current
    val locale = currentLocale()
    val from = formatClock(start, zone, locale)
    return if (precision == "instant") from else "$from–${formatClock(endExclusive, zone, locale)}"
}

@Composable
private fun kindColor(kind: String): Color = when (kind) {
    "deadline", "expiry" -> OmTheme.colors.danger
    "reminder" -> OmTheme.colors.warning
    "visit", "episode", "episodic" -> OmTheme.colors.success
    else -> OmTheme.colors.accent
}

@Composable
private fun kindLabel(kind: String): String = when (kind) {
    "visit" -> stringResource(R.string.debug_kind_visit)
    "event", "calendar_event" -> stringResource(R.string.debug_kind_event)
    "deadline" -> stringResource(R.string.debug_kind_deadline)
    "reminder" -> stringResource(R.string.debug_kind_reminder)
    "expiry" -> stringResource(R.string.debug_kind_expiry)
    "appointment" -> stringResource(R.string.debug_kind_appointment)
    else -> humanizeCode(kind)
}

@Composable
private fun precisionLabel(precision: String): String = when (precision) {
    "instant" -> stringResource(R.string.debug_precision_instant)
    "day" -> stringResource(R.string.debug_precision_day)
    "month" -> stringResource(R.string.debug_month)
    "range" -> stringResource(R.string.debug_precision_range)
    "year" -> stringResource(R.string.debug_precision_year)
    else -> humanizeCode(precision)
}

@Composable
private fun originLabel(origin: String): String = when (origin) {
    "projection" -> stringResource(R.string.debug_origin_projection)
    "annotation" -> stringResource(R.string.debug_origin_annotation)
    "mention" -> stringResource(R.string.debug_origin_mention)
    else -> humanizeCode(origin)
}
