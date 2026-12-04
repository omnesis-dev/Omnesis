// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import dagger.hilt.android.testing.HiltTestApplication
import dev.omnesis.android.BuildConfig
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeFalse
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@HiltAndroidTest
@RunWith(RobolectricTestRunner::class)
@Config(application = HiltTestApplication::class, sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ConversationRecordingNavigationTest {
    @get:Rule(order = 0) val hilt = HiltAndroidRule(this)
    @get:Rule(order = 1) val hostActivity = HomeScaffoldHostActivityRule()
    @get:Rule(order = 2) val compose = createAndroidComposeRule<HomeScaffoldHostActivity>()
    private lateinit var harness: HomeScaffoldHarness

    @Before
    fun setUp() {
        harness = HomeScaffoldHarness(compose)
    }

    @After
    fun tearDown() {
        harness.close()
    }

    @Test
    fun playRedirectsLegacyRecordingDestinationsWithoutOpeningTheFeature() {
        assumeFalse(BuildConfig.CONVERSATION_RECORDING_ENABLED)
        harness.pair()
        harness.composeShell()
        for (route in listOf("recordings", "recordings/synthetic-recording/speakers?title=Example")) {
            compose.runOnIdle { harness.nav.navigate(route) }
            compose.waitForIdle()
            compose.runOnIdle { assertEquals("agent", harness.currentRoute) }
        }
    }
}
