// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import java.text.DateFormat
import java.time.Instant
import java.time.ZoneId
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/*
 * Times as the phone's owner set them up. Android's `java.text` formats follow the phone's 24-hour
 * switch as well as its language; `java.time` ones follow the language alone.
 */

/** "09:12" or "9:12 AM", with the seconds when [seconds] is set. */
fun phoneTime(
    at: Instant,
    zone: ZoneId = ZoneId.systemDefault(),
    locale: Locale = Locale.getDefault(),
    seconds: Boolean = false,
): String = DateFormat.getTimeInstance(if (seconds) DateFormat.MEDIUM else DateFormat.SHORT, locale).at(at, zone)

/** "14 Mar 2026, 09:12" or "Mar 14, 2026, 9:12 AM". */
fun phoneDateTime(
    at: Instant,
    zone: ZoneId = ZoneId.systemDefault(),
    locale: Locale = Locale.getDefault(),
): String = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale).at(at, zone)

private fun DateFormat.at(at: Instant, zone: ZoneId): String {
    timeZone = TimeZone.getTimeZone(zone)
    return format(Date.from(at))
}
