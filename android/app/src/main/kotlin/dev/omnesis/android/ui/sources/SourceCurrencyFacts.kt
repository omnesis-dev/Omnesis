// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.SourceCurrency
import java.time.Duration
import java.time.Instant

/** A sentence that takes the time it is about. */
internal data class CurrencyDate(@StringRes val text: Int, val at: Instant)

/**
 * What a [SourceCurrency] says to a person: its dates, the strongest claim first, then a
 * sentence where the dates alone would claim too much or say nothing.
 */
internal data class CurrencyFacts(val dates: List<CurrencyDate>, @StringRes val note: Int?)

/** Two dates closer than this read as the same moment. */
private val SAME_MOMENT: Duration = Duration.ofMinutes(1)

internal fun currencyFacts(currency: SourceCurrency): CurrencyFacts {
    if (currency.standard == "clock") return CurrencyFacts(emptyList(), R.string.source_currency_clock)
    val vouched = currency.vouchedAt
    val checked = currency.checkedAt?.takeIf { vouched == null || Duration.between(vouched, it) >= SAME_MOMENT }
    val dates = listOfNotNull(
        vouched?.let { CurrencyDate(R.string.source_currency_everything_through, it) },
        checked?.let { CurrencyDate(R.string.source_currency_last_looked, it) },
    )
    val note = when {
        currency.setAside -> R.string.source_currency_set_aside
        dates.isEmpty() -> R.string.source_currency_never
        currency.standard == "read" -> R.string.source_currency_read
        currency.standard == "vouched" && vouched == null -> R.string.source_currency_unconfirmed
        else -> null
    }
    return CurrencyFacts(dates, note)
}
