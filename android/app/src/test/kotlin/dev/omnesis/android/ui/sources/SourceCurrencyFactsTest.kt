// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.SourceCurrency
import org.junit.Assert.assertEquals
import org.junit.Test

class SourceCurrencyFactsTest {
    private val early = "2026-01-02T09:00:00Z"
    private val late = "2026-01-02T09:05:00Z"

    private fun facts(currency: SourceCurrency) = currencyFacts(currency).let { facts -> facts.dates.map { it.text } to facts.note }

    @Test
    fun `the strongest date comes first and the same moment is said once`() {
        val through = R.string.source_currency_everything_through
        val looked = R.string.source_currency_last_looked
        assertEquals(listOf(through, looked) to null, facts(SourceCurrency("vouched", checkedThrough = late, vouchedThrough = early)))
        assertEquals(listOf(through) to null, facts(SourceCurrency("vouched", checkedThrough = early, vouchedThrough = early)))
        assertEquals(
            listOf(looked) to R.string.source_currency_unconfirmed,
            facts(SourceCurrency("vouched", checkedThrough = early)),
        )
    }

    @Test
    fun `a source that cannot prove completeness says so`() {
        assertEquals(
            listOf(R.string.source_currency_last_looked) to R.string.source_currency_read,
            facts(SourceCurrency("read", checkedThrough = early)),
        )
        assertEquals(emptyList<Int>() to R.string.source_currency_clock, facts(SourceCurrency("clock", checkedThrough = early)))
        assertEquals(emptyList<Int>() to R.string.source_currency_never, facts(SourceCurrency("read")))
    }

    @Test
    fun `a device set aside keeps its date`() {
        assertEquals(
            listOf(R.string.source_currency_last_looked) to R.string.source_currency_set_aside,
            facts(SourceCurrency("read", checkedThrough = early, setAside = true)),
        )
    }
}
