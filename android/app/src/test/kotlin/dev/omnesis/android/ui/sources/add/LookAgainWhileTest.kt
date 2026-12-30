// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The page looks for a computer only while it says that there is none, and only while it is in front. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LookAgainWhileTest {
    @get:Rule val compose = createComposeRule()

    private class Screen : LifecycleOwner {
        override val lifecycle = LifecycleRegistry.createUnsafe(this).apply { currentState = Lifecycle.State.RESUMED }
    }

    @Test
    fun it_looks_every_five_seconds_while_the_page_waits_in_front() {
        val screen = Screen()
        var waiting by mutableStateOf(true)
        var looks = 0
        compose.mainClock.autoAdvance = false
        compose.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides screen) { LookAgainWhile(waiting) { looks += 1 } }
        }
        fun pass(periods: Int) = compose.mainClock.advanceTimeBy(periods * LOOK_AGAIN_MS + 500)

        pass(3)
        assertEquals(3, looks)

        compose.runOnUiThread { screen.lifecycle.currentState = Lifecycle.State.STARTED }
        pass(3)
        assertEquals("behind another screen", 3, looks)

        compose.runOnUiThread { screen.lifecycle.currentState = Lifecycle.State.RESUMED }
        pass(1)
        assertEquals(4, looks)

        compose.runOnUiThread {
            waiting = false
            Snapshot.sendApplyNotifications()
        }
        repeat(2) { compose.mainClock.advanceTimeByFrame() }
        pass(3)
        assertEquals("a computer was found", 4, looks)
    }
}
