// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ActivityScenario
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Test

class JourneyFrameTest : JourneyTest() {
    @Test
    fun waitingForIdleProcessesASingleScrollAndClosingReleasesObservers() {
        val scroll = ScrollState(0)
        val status = MutableStateFlow(false)
        ActivityScenario.launch(ComponentActivity::class.java).use { host ->
            host.onActivity { activity ->
                activity.setContent {
                    status.collectAsStateWithLifecycle()
                    Column(Modifier.size(96.dp).verticalScroll(scroll).testTag("panel")) {
                        Spacer(Modifier.height(640.dp))
                    }
                }
            }
            compose.onNodeWithTag("panel").performSemanticsAction(SemanticsActions.ScrollBy) {
                it(0f, 100f)
            }
            // No manual frame or waitUntil: the next semantics lookup
            // in performScrollTo must already see the new geometry.
            compose.waitForIdle()
            assertEquals(100, scroll.value)
            assertEquals(1, status.subscriptionCount.value)
        }
        closeApp()
        assertEquals(0, status.subscriptionCount.value)
    }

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
