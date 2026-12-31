// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test

/** The phone's own 24-hour switch exists only in Android's `java.text`; here the locale alone picks the clock. */
class PhoneClockTest {
    private val at = Instant.parse("2026-03-14T18:05:09Z")
    private val zone = ZoneId.of("America/New_York")

    @Test
    fun `a 12-hour clock writes the time in the phone's zone`() {
        assertEquals("2:05 PM", phoneTime(at, zone, Locale.US).plain())
        assertEquals("2:05:09 PM", phoneTime(at, zone, Locale.US, seconds = true).plain())
        assertEquals("Mar 14, 2026, 2:05 PM", phoneDateTime(at, zone, Locale.US).plain())
    }

    @Test
    fun `a 24-hour clock writes the time in the phone's zone`() {
        assertEquals("14:05", phoneTime(at, zone, Locale.UK))
        assertEquals("14:05:09", phoneTime(at, zone, Locale.UK, seconds = true))
        assertEquals("14 Mar 2026, 14:05", phoneDateTime(at, zone, Locale.UK))
    }

    /** Some versions of the locale data put a narrow space before AM and PM. */
    private fun String.plain() = replace('\u202F', ' ')
}
