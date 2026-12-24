// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.debug.CalendarAnnotation
import dev.omnesis.android.transport.dto.debug.CalendarEntry
import dev.omnesis.android.transport.dto.debug.CalendarPage
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CalendarModelTest {
    private val utc = ZoneOffset.UTC
    private fun at(text: String) = Instant.parse(text).toEpochMilli()

    private fun entry(
        start: String,
        end: String,
        precision: String = "day",
        kind: String = "event",
        origin: String = "projection",
        allDay: Boolean = true,
        id: String = "e",
    ) = CalendarEntry(id, origin = origin, kind = kind, precision = precision, start = at(start), endExclusive = at(end), allDay = allDay)

    @Test
    fun aDayEndsBeforeTheMidnightThatClosesIt() {
        val day = entry("2027-03-01T00:00:00Z", "2027-03-02T00:00:00Z")
        assertEquals(listOf(LocalDate.of(2027, 3, 1)), day.days(utc))
    }

    @Test
    fun aRangeSitsOnEachOfItsDays() {
        val trip = entry("2027-03-01T00:00:00Z", "2027-03-04T00:00:00Z", precision = "range")
        assertEquals(3, trip.days(utc).size)
    }

    @Test
    fun aMomentSomewhereInARangeSitsOnItsLastDay() {
        val expiry = entry("2027-03-01T00:00:00Z", "2027-04-01T00:00:00Z", precision = "range", kind = "expiry")
        assertTrue(expiry.isMomentWindow)
        assertEquals(listOf(LocalDate.of(2027, 3, 31)), expiry.days(utc))
    }

    @Test
    fun looseDatesAreBannersAndSitOnNoDay() {
        assertTrue(entry("2027-03-01T00:00:00Z", "2027-04-01T00:00:00Z", precision = "month").isBanner)
        assertTrue(entry("2027-01-01T00:00:00Z", "2027-03-01T00:00:00Z", precision = "range").isBanner)
        val mention = entry("2027-01-01T00:00:00Z", "2027-01-10T00:00:00Z", precision = "range", origin = "mention")
        assertTrue(mention.isBanner)
        assertTrue(mention.days(utc).isEmpty())
        assertFalse(mention.copy(origin = "projection").isBanner)
    }

    @Test
    fun aTimeFallsOnTheDayItIsInTheReadersZone() {
        val call = entry("2027-03-01T23:30:00Z", "2027-03-02T00:00:00Z", precision = "instant", allDay = false)
        assertEquals(listOf(LocalDate.of(2027, 3, 1)), call.days(utc))
        assertEquals(listOf(LocalDate.of(2027, 3, 2)), call.days(ZoneId.of("Asia/Tokyo")))
    }

    @Test
    fun anEntryWithNoReadableDatesSitsNowhere() {
        assertTrue(CalendarEntry("x").days(utc).isEmpty())
        assertFalse(CalendarEntry("x").overlaps(listOf(LocalDate.EPOCH), utc))
    }

    @Test
    fun weeksStartOnMondayAndMonthsShowSixOfThem() {
        val sunday = LocalDate.of(2027, 3, 7)
        assertEquals(LocalDate.of(2027, 3, 1), visibleDays(CalendarZoom.Week, sunday).first())
        val month = visibleDays(CalendarZoom.Month, LocalDate.of(2027, 5, 20))
        assertEquals(42, month.size)
        assertEquals(LocalDate.of(2027, 4, 26), month.first())
    }

    @Test
    fun theWindowAskedForReachesPastWhatIsShown() {
        val request = calendarRequest(CalendarZoom.Day, LocalDate.of(2027, 3, 10), utc, nowMs = 0)
        assertEquals(at("2027-03-09T00:00:00Z"), request.fromMs)
        assertEquals(at("2027-03-12T00:00:00Z"), request.toMs)
        assertTrue(request.kinds.isEmpty())
        assertEquals(MOMENT_KINDS, calendarRequest(CalendarZoom.Upcoming, LocalDate.EPOCH, utc, nowMs = 0).kinds)
    }

    @Test
    fun movingByAMonthFromItsLastDayDoesNotSkipOne() {
        assertEquals(LocalDate.of(2027, 2, 1), shiftAnchor(CalendarZoom.Month, LocalDate.of(2027, 1, 31), 1))
    }

    @Test
    fun pagesAreJoinedAndTheirOverlapDropped() = runBlocking {
        val pages = mapOf(
            null to CalendarPage(listOf(CalendarEntry("a"), CalendarEntry("b")), nextCursor = "2"),
            "2" to CalendarPage(listOf(CalendarEntry("b"), CalendarEntry("c"))),
        )
        val window = readCalendar { pages.getValue(it) }
        assertEquals(listOf("a", "b", "c"), window.entries.map { it.id })
        assertFalse(window.capped)
    }

    @Test
    fun readingStopsAtThePageLimitAndSaysSo() = runBlocking {
        var page = 0
        val window = readCalendar(maxPages = 3) { CalendarPage(listOf(CalendarEntry("e$page")), nextCursor = "${++page}") }
        assertEquals(3, window.entries.size)
        assertTrue(window.capped)
    }

    @Test
    fun aCursorThatComesBackFailsRatherThanLoops() {
        assertThrows(GatewayException.InvalidResponse::class.java) {
            runBlocking { readCalendar { CalendarPage(nextCursor = "same") } }
        }
    }

    @Test
    fun aDayIsGroupedByWhatItsEntriesAre() {
        fun of(id: String, kind: String = "event", origin: String = "projection", allDay: Boolean = false) =
            CalendarEntry(id, kind = kind, origin = origin, allDay = allDay)
        val groups = groupDay(listOf(of("call"), of("due", "deadline"), of("holiday", allDay = true), of("walk", "visit"), of("said", origin = "mention")))
        assertEquals(listOf("call"), groups.timed.map { it.id })
        assertEquals(listOf("due", "holiday"), groups.allDay.map { it.id })
        assertEquals(listOf("walk"), groups.activity.map { it.id })
        assertEquals(listOf("said"), groups.mentions.map { it.id })
    }

    @Test
    fun aReadingAndTheRecordItIsAboutFindEachOther() {
        val record = CalendarEntry("r", origin = "projection")
        val reading = CalendarEntry("a", origin = "annotation", annotation = CalendarAnnotation(projectionIds = listOf("r")))
        val all = listOf(record, reading, CalendarEntry("other", origin = "projection"))
        assertEquals(listOf(reading), record.related(all))
        assertEquals(listOf(record), reading.related(all))
    }
}
