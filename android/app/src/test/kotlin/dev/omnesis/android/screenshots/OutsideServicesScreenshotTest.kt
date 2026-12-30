// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.models.ModelsContent
import dev.omnesis.android.ui.models.OutsideServicesChoice
import dev.omnesis.android.ui.models.sampleModelsOverview
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The switch for outside AI services at the end of the Models page, and the question it asks. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h1300dp-xxhdpi")
class OutsideServicesScreenshotTest {
    @get:Rule val compose = createComposeRule()

    @Test fun allowed_light() = shot("allowed_light", dark = false, allowed = true)

    @Test fun allowed_dark() = shot("allowed_dark", dark = true, allowed = true)

    @Test fun stopped_failed_light() = shot("stopped_failed_light", dark = false, allowed = false, OutsideServicesChoice(failed = true))

    @Test fun stopped_failed_dark() = shot("stopped_failed_dark", dark = true, allowed = false, OutsideServicesChoice(failed = true))

    @Test fun question_light() = shot("question_light", dark = false, allowed = false, tap = true)

    @Test fun question_dark() = shot("question_dark", dark = true, allowed = false, tap = true)

    @Test
    @Config(qualifiers = "de-w411dp-h1300dp-xxhdpi")
    fun allowed_german() = shot("allowed_german", dark = false, allowed = true)

    @OptIn(ExperimentalRoborazziApi::class)
    private fun shot(name: String, dark: Boolean, allowed: Boolean, choice: OutsideServicesChoice = OutsideServicesChoice(), tap: Boolean = false) {
        val overview = sampleModelsOverview().let { it.copy(inference = it.inference.copy(allowRemoteInference = allowed)) }
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize(), color = OmTheme.colors.bgPrimary) {
                        ModelsContent(
                            state = Loadable.Content(overview),
                            connection = ConnectionState.Connected("d1", "Studio Northstar", listOf("read", "admin")),
                            onBack = {},
                            onRetry = {},
                            outside = choice,
                        )
                    }
                }
            }
        }
        val switch = compose.onNode(isToggleable()).performScrollTo()
        if (tap) switch.performClick()
        compose.waitForIdle()
        captureScreenRoboImage("src/test/roborazzi/outside_ai_$name.png")
    }
}
