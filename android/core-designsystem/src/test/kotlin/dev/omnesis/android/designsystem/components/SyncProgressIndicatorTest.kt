// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.designsystem.components

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SyncProgressIndicatorTest {
    @Test
    fun `a known total reads as a count of it`() {
        assertEquals("2,340 of 5,787", syncProgressCount(2_340, 5_787, Locale.US))
        assertEquals(2_340f / 5_787f, syncProgressFraction(2_340, 5_787)!!, 0.0001f)
    }

    @Test
    fun `an unknown total reads as a running count with no fill`() {
        assertEquals("1,204 so far", syncProgressCount(1_204, null, Locale.US))
        assertNull(syncProgressFraction(1_204, null))
    }

    @Test
    fun `nothing gone through and no total shows no count`() {
        assertNull(syncProgressCount(0, null, Locale.US))
    }

    @Test
    fun `an empty total runs indeterminate rather than dividing by zero`() {
        assertNull(syncProgressFraction(0, 0))
        assertNull(syncProgressCount(0, 0, Locale.US))
    }

    @Test
    fun `the count never reads past its total`() {
        assertEquals("10 of 10", syncProgressCount(12, 10, Locale.US))
        assertEquals(1f, syncProgressFraction(12, 10)!!, 0f)
    }

    @Test
    fun `the count follows the reader's locale`() {
        assertEquals("2.340 of 5.787", syncProgressCount(2_340, 5_787, Locale.GERMANY))
    }
}
