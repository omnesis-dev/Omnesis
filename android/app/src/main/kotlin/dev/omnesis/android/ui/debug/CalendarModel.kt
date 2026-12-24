// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.debug.CalendarEntry
import dev.omnesis.android.transport.dto.debug.CalendarPage
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

// Where each entry of the calendar goes. The same rules as the portal's calendar, so both put an
// entry on the same day.

enum class CalendarZoom { Day, Week, Month, Upcoming }

/** Kinds that name one moment to act by, such as a deadline. */
internal val MOMENT_KINDS = setOf("deadline", "reminder", "expiry")

/** Kinds that record something the owner did. */
private val ACTIVITY_KINDS = setOf("visit", "episode", "episodic")

private const val DAY_MS = 86_400_000L
private const val CALENDAR_MAX_PAGES = 20
private const val UPCOMING_DAYS = 399L
internal const val MAX_BANNERS = 4

/** The last millisecond the entry covers. */
internal val CalendarEntry.endMs: Long get() = endExclusive - 1

private val CalendarEntry.hasDates: Boolean get() = start > 0 && endExclusive > 0

/** A window of a day or more in which one moment falls, such as "expires in March". */
internal val CalendarEntry.isMomentWindow: Boolean
    get() = precision == "range" && kind in MOMENT_KINDS && endMs - start >= DAY_MS

/** Too loose to sit on a day: a month, a year, or a long range. It is listed above the days. */
internal val CalendarEntry.isBanner: Boolean
    get() {
        val span = endMs - start
        return precision == "month" || precision == "year" ||
            (precision == "range" && !isMomentWindow && span > 35 * DAY_MS) ||
            (origin == "mention" && precision == "range" && span > 7 * DAY_MS)
    }

private fun dayOf(ms: Long, zone: ZoneId): LocalDate = Instant.ofEpochMilli(ms).atZone(zone).toLocalDate()

/** The days an entry sits on: the last one of a moment window, every one of an ordinary range. */
internal fun CalendarEntry.days(zone: ZoneId): List<LocalDate> {
    if (!hasDates) return emptyList()
    if (isMomentWindow) return listOf(dayOf(endMs, zone))
    if (precision == "instant" || (!allDay && endMs - start < DAY_MS)) return listOf(dayOf(start, zone))
    if (isBanner) return emptyList()
    val last = dayOf(endMs, zone)
    return generateSequence(dayOf(start, zone)) { it.plusDays(1) }.takeWhile { it <= last }.toList()
}

internal fun CalendarEntry.overlaps(days: List<LocalDate>, zone: ZoneId): Boolean =
    days.isNotEmpty() && hasDates && dayOf(endMs, zone) >= days.first() && dayOf(start, zone) <= days.last()

/** The days a zoom shows around [anchor]. Weeks start on Monday; a month is six whole weeks. */
internal fun visibleDays(zoom: CalendarZoom, anchor: LocalDate): List<LocalDate> = when (zoom) {
    CalendarZoom.Day -> listOf(anchor)
    CalendarZoom.Week -> weekOf(anchor)
    CalendarZoom.Month -> {
        val first = anchor.withDayOfMonth(1).with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        List(42) { first.plusDays(it.toLong()) }
    }
    CalendarZoom.Upcoming -> emptyList()
}

private fun weekOf(day: LocalDate): List<LocalDate> {
    val monday = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
    return List(7) { monday.plusDays(it.toLong()) }
}

internal fun shiftAnchor(zoom: CalendarZoom, anchor: LocalDate, by: Long): LocalDate = when (zoom) {
    CalendarZoom.Day, CalendarZoom.Upcoming -> anchor.plusDays(by)
    CalendarZoom.Week -> anchor.plusWeeks(by)
    CalendarZoom.Month -> anchor.withDayOfMonth(1).plusMonths(by)
}

/** The span to ask the gateway for, in epoch milliseconds, and the kinds to limit it to. */
internal data class CalendarRequest(val fromMs: Long, val toMs: Long, val kinds: Set<String> = emptySet())

/**
 * One day more than is shown on each side, because a day in the phone's zone can hold a date the
 * gateway keeps in another. Upcoming looks for moments to act by from yesterday to a year ahead.
 */
internal fun calendarRequest(zoom: CalendarZoom, anchor: LocalDate, zone: ZoneId, nowMs: Long): CalendarRequest {
    if (zoom == CalendarZoom.Upcoming) {
        return CalendarRequest(nowMs - DAY_MS, nowMs + UPCOMING_DAYS * DAY_MS, MOMENT_KINDS)
    }
    val days = visibleDays(zoom, anchor)
    return CalendarRequest(
        days.first().minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli(),
        days.last().plusDays(2).atStartOfDay(zone).toInstant().toEpochMilli(),
    )
}

/** Every entry of a window, and what the gateway left out of it. */
data class CalendarWindow(
    val entries: List<CalendarEntry> = emptyList(),
    /** More entries exist than were read. */
    val capped: Boolean = false,
    /** Dates in mail that the decision model judged not worth recording are left out. */
    val mentionsHidden: Boolean = false,
)

/** Reads the window page by page. A cursor that comes back twice fails rather than loops. */
internal suspend fun readCalendar(maxPages: Int = CALENDAR_MAX_PAGES, fetch: suspend (cursor: String?) -> CalendarPage): CalendarWindow {
    val entries = mutableListOf<CalendarEntry>()
    val seen = mutableSetOf<String>()
    var cursor: String? = null
    var truncated = false
    var hidden = false
    repeat(maxPages) {
        val page = fetch(cursor)
        entries += page.items
        truncated = page.truncated
        hidden = hidden || page.coverage?.mentions?.unworthyHidden == true
        val next = page.nextCursor ?: return CalendarWindow(entries.distinctBy { it.id }, truncated, hidden)
        if (!seen.add(next)) throw GatewayException.InvalidResponse("the calendar returned the same page twice")
        cursor = next
    }
    return CalendarWindow(entries.distinctBy { it.id }, capped = true, mentionsHidden = hidden)
}

/** One day's entries under the headings they are listed by. */
internal data class DayGroups(
    val timed: List<CalendarEntry>,
    val allDay: List<CalendarEntry>,
    val activity: List<CalendarEntry>,
    val mentions: List<CalendarEntry>,
)

internal fun groupDay(entries: List<CalendarEntry>): DayGroups {
    val (mentions, facts) = entries.partition { it.origin == "mention" }
    val (moments, rest) = facts.partition { it.kind in MOMENT_KINDS }
    val (activity, planned) = rest.partition { it.kind in ACTIVITY_KINDS }
    val (allDay, timed) = planned.partition { it.allDay }
    return DayGroups(timed, moments + allDay, activity, mentions)
}

internal val CalendarEntry.documentIds: List<String>
    get() = when (origin) {
        "projection" -> listOfNotNull(projection?.documentId)
        "mention" -> listOfNotNull(mention?.documentId)
        else -> annotation?.documentIds.orEmpty()
    }.filter { it.isNotBlank() }.distinct()

internal val CalendarEntry.sourceId: String? get() = projection?.sourceId ?: mention?.sourceId

/** An agent's reading and the record it is about name each other. */
internal fun CalendarEntry.related(entries: List<CalendarEntry>): List<CalendarEntry> = entries.filter { other ->
    other.id != id && when (origin) {
        "annotation" -> other.origin == "projection" && other.id in annotation?.projectionIds.orEmpty()
        "projection" -> other.origin == "annotation" && id in other.annotation?.projectionIds.orEmpty()
        else -> false
    }
}
