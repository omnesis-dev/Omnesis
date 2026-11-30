// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.models.AddBackendForm
import dev.omnesis.android.ui.models.BackendsContent
import dev.omnesis.android.ui.models.ModelPickerContent
import dev.omnesis.android.ui.models.ModelsContent
import dev.omnesis.android.ui.models.confidentialBackendsOverview
import dev.omnesis.android.ui.models.confidentialModelsOverview
import dev.omnesis.android.ui.models.confidentialPresets
import dev.omnesis.android.ui.models.confidentialRecentModels
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The confidential-inference shield on every surface that names a provider or
 * model: the add-backend grid, the backends list, the models screen and the
 * model picker. [ConfidentialShieldTooltipScreenshotTest] captures the tooltip.
 * All data is invented.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ConfidentialShieldScreenshotTest {
    private val connected = ConnectionState.Connected("d1", "Studio Northstar", listOf("read", "admin"))

    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    Box(Modifier.fillMaxWidth().background(OmTheme.colors.bgPrimary)) { content() }
                }
            }
        }
    }

    @Test fun add_backend_grid_confidential_dark() = capture("add_backend_grid_confidential_dark", dark = true) {
        AddBackendForm(presets = confidentialPresets())
    }

    @Test fun add_backend_grid_confidential_light() = capture("add_backend_grid_confidential_light", dark = false) {
        AddBackendForm(presets = confidentialPresets())
    }

    @Test fun backends_confidential_dark() = capture("backends_confidential_dark", dark = true) {
        BackendsContent(Loadable.Content(confidentialBackendsOverview()), onBack = {}, onRetry = {})
    }

    @Test fun backends_confidential_light() = capture("backends_confidential_light", dark = false) {
        BackendsContent(Loadable.Content(confidentialBackendsOverview()), onBack = {}, onRetry = {})
    }

    @Test fun models_confidential_dark() = capture("models_confidential_dark", dark = true) {
        ModelsContent(Loadable.Content(confidentialModelsOverview()), connected, onBack = {}, onRetry = {})
    }

    @Test fun models_confidential_light() = capture("models_confidential_light", dark = false) {
        ModelsContent(Loadable.Content(confidentialModelsOverview()), connected, onBack = {}, onRetry = {})
    }

    @Test fun models_picker_confidential_dark() = capture("models_picker_confidential_dark", dark = true) {
        val overview = confidentialModelsOverview()
        ModelPickerContent(
            cap = overview.capabilities.first { it.role == "agent" },
            overview = overview,
            currentlyConfigured = true,
            recent = confidentialRecentModels(),
        )
    }

    @Test fun models_picker_confidential_light() = capture("models_picker_confidential_light", dark = false) {
        val overview = confidentialModelsOverview()
        ModelPickerContent(
            cap = overview.capabilities.first { it.role == "agent" },
            overview = overview,
            currentlyConfigured = true,
            recent = confidentialRecentModels(),
        )
    }

    @Test fun models_picker_list_confidential_dark() = capture("models_picker_list_confidential_dark", dark = true) {
        val overview = confidentialModelsOverview()
        ModelPickerContent(
            cap = overview.capabilities.first { it.role == "agent" },
            overview = overview,
            currentlyConfigured = true,
            previewSelectedBackend = "tinfoil",
        )
    }
}
