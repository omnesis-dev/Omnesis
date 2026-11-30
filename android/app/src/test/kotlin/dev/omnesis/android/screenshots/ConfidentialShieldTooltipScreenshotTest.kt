// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.models.AddBackendForm
import dev.omnesis.android.ui.models.BackendsContent
import dev.omnesis.android.ui.models.confidentialBackendsOverview
import dev.omnesis.android.ui.models.confidentialPresets
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The explanation a tap on the confidential shield opens, captured with its popup window. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ConfidentialShieldTooltipScreenshotTest {
    @get:Rule val compose = createComposeRule()

    @Test fun add_backend_confidential_tooltip_light() = tooltip("add_backend_confidential_tooltip_light", dark = false) {
        AddBackendForm(presets = confidentialPresets())
    }

    @Test fun add_backend_confidential_tooltip_dark() = tooltip("add_backend_confidential_tooltip_dark", dark = true) {
        AddBackendForm(presets = confidentialPresets())
    }

    @Test fun backends_confidential_tooltip_light() = tooltip("backends_confidential_tooltip_light", dark = false, scroll = true) {
        BackendsContent(Loadable.Content(confidentialBackendsOverview()), onBack = {}, onRetry = {})
    }

    @OptIn(ExperimentalRoborazziApi::class)
    /** `scroll` brings the shield into view first, on a screen that lists it below the fold. */
    private fun tooltip(name: String, dark: Boolean, scroll: Boolean = false, content: @Composable () -> Unit) {
        val explanation = ApplicationProvider.getApplicationContext<android.content.Context>()
            .getString(R.string.confidential_inference_explanation)
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize(), color = OmTheme.colors.bgPrimary) { content() }
                }
            }
        }
        val shield = compose.onNodeWithContentDescription(explanation, useUnmergedTree = true)
        if (scroll) shield.performScrollTo()
        shield.performClick()
        compose.mainClock.advanceTimeBy(500)
        compose.waitForIdle()
        captureScreenRoboImage("src/test/roborazzi/$name.png")
    }
}
