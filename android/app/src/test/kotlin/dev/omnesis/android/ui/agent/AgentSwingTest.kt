// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AgentSwingTest {
    @get:Rule val compose = createComposeRule()

    @Test fun swing_repeats_after_five_seconds_and_freezes_on_the_mark_for_reduced_motion() {
        compose.mainClock.autoAdvance = false
        val reduced = mutableStateOf(false)
        lateinit var frame: State<Int>
        compose.setContent { frame = rememberSwingFrame(reduceMotion = reduced.value) }

        compose.mainClock.advanceTimeByFrame()
        assertEquals(0, frame.value)
        // Allow for rounding up to the next display frame.
        compose.mainClock.advanceTimeBy(3_840)
        assertTrue(frame.value in 95..97)
        compose.mainClock.advanceTimeBy(1_200)
        assertTrue(frame.value in 0..2)

        compose.runOnIdle { reduced.value = true }
        compose.mainClock.advanceTimeByFrame()
        assertEquals(96, frame.value)
        compose.mainClock.advanceTimeBy(1_000)
        assertEquals(96, frame.value)
    }
}
