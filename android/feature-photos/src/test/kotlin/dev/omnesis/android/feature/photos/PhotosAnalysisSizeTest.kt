// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotosAnalysisSizeTest {
    @Test
    fun `a screenshot is read at its own size`() {
        assertEquals(1080 to 2400, analysisSize(1080, 2400))
    }

    @Test
    fun `a photo of any size fits the memory allowed for it and keeps its shape`() {
        for ((width, height) in listOf(4080 to 3060, 8160 to 6120, 12_000 to 9_000, 12_000 to 1_400)) {
            val (w, h) = analysisSize(width, height)
            assertTrue("$w x $h", w.toLong() * h <= ANALYSIS_MAX_PIXELS)
            assertEquals(width.toDouble() / height, w.toDouble() / h, 0.02)
        }
    }

    @Test
    fun `an extremely narrow picture keeps at least one pixel a side`() {
        assertEquals(1, analysisSize(100_000_000, 1).second)
    }
}
