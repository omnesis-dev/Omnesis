// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.LaunchedEffect
import androidx.test.core.app.ActivityScenario
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Test

class JourneyFrameTest : JourneyTest() {
    @Test
    fun statusFromAWorkerResumesTheCompositionOnTheUiThread() {
        val ready = MutableStateFlow(false)
        val resumed = AtomicReference<Thread>()
        val ui = Looper.getMainLooper().thread
        ActivityScenario.launch(ComponentActivity::class.java).use { host ->
            host.onActivity { activity ->
                activity.setContent {
                    LaunchedEffect(Unit) {
                        ready.first { it }
                        resumed.set(Thread.currentThread())
                    }
                }
            }
            waitUntil(STEP_TIMEOUT_MS, { "The status collector did not start" }) {
                ready.subscriptionCount.value > 0
            }
            // Publish on the instrumentation thread, as a worker would.
            assertNotSame(ui, Thread.currentThread())
            ready.value = true
            waitUntil(STEP_TIMEOUT_MS, { "The status collector did not resume" }) { resumed.get() != null }
            assertSame(ui, resumed.get())
        }
    }
}
