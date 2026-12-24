// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.text.format.Formatter
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** The zone the Debug screens show times in. A render that must not change by host fixes it. */
val LocalDebugZone = staticCompositionLocalOf<ZoneId> { ZoneId.systemDefault() }

@Composable
internal fun currentLocale(): Locale = LocalConfiguration.current.locales[0]

/** The text of a time, or a dash for one that is missing or unreadable. */
@Composable
internal fun instantText(epochMs: Long?): String = formatInstant(epochMs, LocalDebugZone.current, currentLocale())

internal fun formatInstant(epochMs: Long?, zone: ZoneId, locale: Locale): String {
    if (epochMs == null || epochMs <= 0) return MISSING
    return DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
        .withLocale(locale).withZone(zone).format(Instant.ofEpochMilli(epochMs))
}

internal fun formatClock(epochMs: Long, zone: ZoneId, locale: Locale): String =
    DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withZone(zone).format(Instant.ofEpochMilli(epochMs))

internal fun formatDay(day: LocalDate, locale: Locale, style: FormatStyle = FormatStyle.MEDIUM): String =
    DateTimeFormatter.ofLocalizedDate(style).withLocale(locale).format(day)

internal fun formatDay(epochMs: Long, zone: ZoneId, locale: Locale): String =
    formatDay(Instant.ofEpochMilli(epochMs).atZone(zone).toLocalDate(), locale)

@Composable
internal fun numberText(value: Long?): String =
    value?.let { NumberFormat.getIntegerInstance(currentLocale()).format(it) } ?: MISSING

@Composable
internal fun numberText(value: Int?): String = numberText(value?.toLong())

/** A number with up to [digits] decimals. */
@Composable
internal fun decimalText(value: Double?, digits: Int = 1): String = value?.let {
    NumberFormat.getNumberInstance(currentLocale()).apply { maximumFractionDigits = digits }.format(it)
} ?: MISSING

/** A fraction from 0 to 1 as a percentage. */
@Composable
internal fun percentText(fraction: Double?, digits: Int = 0): String = fraction?.let {
    NumberFormat.getPercentInstance(currentLocale()).apply { maximumFractionDigits = digits }.format(it)
} ?: MISSING

@Composable
internal fun bytesText(bytes: Long): String = Formatter.formatShortFileSize(LocalContext.current, bytes)

internal const val DAY_IN_MS = 86_400_000.0

/** A duration in its largest whole unit, such as "350ms", "12s", "5m" or "3h". */
@Composable
internal fun durationText(ms: Double?): String {
    if (ms == null) return MISSING
    val (amount, unit) = durationParts(ms)
    return MeasureFormat.getInstance(currentLocale(), MeasureFormat.FormatWidth.SHORT, numberFormat(currentLocale(), amount))
        .format(Measure(amount, unit))
}

private fun numberFormat(locale: Locale, amount: Double): android.icu.text.NumberFormat =
    android.icu.text.NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = if (amount < 10) 1 else 0 }

internal fun durationParts(ms: Double): Pair<Double, MeasureUnit> = when {
    ms < 1_000 -> ms to MeasureUnit.MILLISECOND
    ms < 60_000 -> ms / 1_000 to MeasureUnit.SECOND
    ms < 3_600_000 -> ms / 60_000 to MeasureUnit.MINUTE
    ms < 86_400_000 -> ms / 3_600_000 to MeasureUnit.HOUR
    else -> ms / 86_400_000 to MeasureUnit.DAY
}

private val PrettyJson = Json { prettyPrint = true }

internal fun JsonElement.pretty(): String =
    if (this is JsonPrimitive && isString) content else PrettyJson.encodeToString(JsonElement.serializer(), this)

/** One database cell as text; null stays distinguishable from an empty string. */
internal fun JsonElement?.cellText(): String = when (this) {
    null, JsonNull -> "NULL"
    is JsonPrimitive -> content
    else -> toString()
}

/**
 * A code the gateway sent, made readable for a value this build has no words for: `near-duplicate`
 * reads "Near duplicate".
 */
internal fun humanizeCode(code: String): String =
    code.replace(Regex("[_-]+"), " ").trim().replaceFirstChar { it.titlecase(Locale.ROOT) }

internal const val MISSING = "—"
