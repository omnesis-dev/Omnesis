// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.session

import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import dagger.hilt.EntryPoint
import dagger.hilt.EntryPoints
import dagger.hilt.InstallIn
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dagger.hilt.components.SingletonComponent
import dev.omnesis.android.BuildConfig
import dev.omnesis.android.feature.recording.RecordingAvailabilityMemory
import dev.omnesis.android.feature.recording.RecordingController
import dev.omnesis.android.feature.recording.RecordingSessionProvider
import dev.omnesis.android.feature.recording.RecordingState
import dev.omnesis.android.feature.recording.ui.RecordingAvailability.Availability
import dev.omnesis.android.ui.home.HomeScaffoldHarnessEntryPoint
import dev.omnesis.android.ui.home.MockGateway
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@EntryPoint
@InstallIn(SingletonComponent::class)
interface RecordingGateEntryPoint {
    fun controller(): RecordingController
    fun sessions(): RecordingSessionProvider
    fun memory(): RecordingAvailabilityMemory
}

/** A real paired Hilt session must keep Play gated even when the gateway and offline cache offer it. */
@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34])
class ConversationRecordingGateTest {
    @get:Rule val hilt = HiltAndroidRule(this)
    private val context get() = ApplicationProvider.getApplicationContext<HiltTestApplication>()
    private val graph get() = EntryPoints.get(context, HomeScaffoldHarnessEntryPoint::class.java)
    private val recording get() = EntryPoints.get(context, RecordingGateEntryPoint::class.java)
    private val gateway = MockGateway()

    @Before fun setup() {
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        gateway.statusJson = """{"experimental":true,"capabilities":{"recordings":{"min":1,"max":1}}}"""
    }

    @After fun close() {
        runCatching { graph.sessionManager().beginRepair() }
        gateway.close()
    }

    @Test fun the_live_gateway_and_remembered_answer_cannot_enable_a_disabled_edition() = runBlocking {
        val manager = graph.sessionManager()
        val pairing = manager.pairFromQr("""{"v":4,"gatewayUrl":"${gateway.url.trimEnd('/')}","pairingCode":"SYNTHETIC","tls":{"mode":"pinned-leaf-strict","fingerprint":"${gateway.fingerprint}"}}""")
        assertTrue(manager.refreshStatus())
        val expected = if (BuildConfig.CONVERSATION_RECORDING_ENABLED) Availability.AVAILABLE else Availability.UNAVAILABLE
        assertEquals(expected, manager.recordingAvailability.value)
        assertEquals(BuildConfig.CONVERSATION_RECORDING_ENABLED, recording.sessions().gateway() != null)
        recording.memory().remember(pairing.recordingKey(), Availability.AVAILABLE)
        manager.updateGatewayUrl(pairing.url)
        assertEquals(expected, manager.recordingAvailability.value)
        if (!BuildConfig.CONVERSATION_RECORDING_ENABLED) {
            assertNull(recording.controller().begin("Synthetic conversation"))
            assertEquals(RecordingState.Idle, recording.controller().state.value)
            assertTrue(gateway.requests.none { "/recordings" in it })
        }
    }
}
