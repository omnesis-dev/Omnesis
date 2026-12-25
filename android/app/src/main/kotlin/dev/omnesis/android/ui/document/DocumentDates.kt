// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.DocumentDate
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

private val YEAR = Regex("\\d{4}")
private val YEAR_MONTH = Regex("\\d{4}-\\d{2}")

/** `2026`, `2026-08` or `2026-08-04` written at its own precision; anything else as it came. */
internal fun formatFoundDate(value: String, locale: Locale): String = runCatching {
    when {
        YEAR.matches(value) -> value
        YEAR_MONTH.matches(value) -> YearMonth.parse(value)
            .format(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "yMMM"), locale))
        else -> LocalDate.parse(value).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale))
    }
}.getOrDefault(value)

/**
 * What a date in the text resolved to: one date, both ends of a range, or the known end of an open
 * one after its word from [modWord]. Null when the gateway resolved nothing.
 */
internal fun documentDateLabel(date: DocumentDate, locale: Locale, modWord: (String) -> String): String? {
    val start = date.resolvedStart?.takeIf { it.isNotBlank() }?.let { formatFoundDate(it, locale) }
    val end = date.resolvedEnd?.takeIf { it.isNotBlank() }?.let { formatFoundDate(it, locale) }
    if (date.kind != "range") return start ?: end
    if (start != null && end != null) return "$start – $end"
    val only = start ?: end ?: return null
    return date.mod?.let { "${modWord(it)} $only" } ?: only
}

/** One date found in the document over the words it was read from. */
@Composable
internal fun DocumentDateRow(date: DocumentDate) {
    val c = OmTheme.colors
    val words = mapOf(
        "before" to stringResource(R.string.document_date_before),
        "after" to stringResource(R.string.document_date_after),
        "since" to stringResource(R.string.document_date_since),
        "until" to stringResource(R.string.document_date_until),
    )
    val locale = LocalConfiguration.current.locales[0]
    val label = documentDateLabel(date, locale) { words[it] ?: it } ?: return
    Column {
        Text(label, fontSize = 13.sp, fontWeight = FontWeight.Medium, color = c.textPrimary)
        if (date.text.isNotBlank()) {
            Text(date.text, fontSize = 12.sp, fontStyle = FontStyle.Italic, color = c.textSecondary)
        }
    }
}
