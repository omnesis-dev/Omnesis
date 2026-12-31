// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.ClaudeCodeBackendStatus
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.CodexLoginFlow
import dev.omnesis.android.transport.dto.CodexRuntimeStatus
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.models.BackendDetailContent
import dev.omnesis.android.ui.models.BackendsContent
import dev.omnesis.android.ui.models.BackendsViewModel
import dev.omnesis.android.ui.models.ClaudeCodeContent
import dev.omnesis.android.ui.models.CodexContent
import dev.omnesis.android.ui.models.DecisionSetupContent
import dev.omnesis.android.ui.models.DecisionUiState
import dev.omnesis.android.ui.models.ModelPickerContent
import dev.omnesis.android.ui.models.ModelsContent
import dev.omnesis.android.ui.models.ModelsViewModel
import dev.omnesis.android.ui.models.ProviderKeyContent
import dev.omnesis.android.ui.models.confidentialBackendsOverview
import dev.omnesis.android.ui.models.confidentialModelsOverview
import dev.omnesis.android.ui.models.confidentialRecentModels
import dev.omnesis.android.ui.models.ModelManagement
import dev.omnesis.android.ui.models.sampleBackendDetailRow
import dev.omnesis.android.ui.models.sampleBackendsOverview
import dev.omnesis.android.ui.models.sampleCredentials
import dev.omnesis.android.ui.models.sampleDecisionOverview
import dev.omnesis.android.ui.models.sampleModelsOverview
import dev.omnesis.android.ui.models.sampleSystemInfo
import dev.omnesis.android.ui.models.sampleVerifyStates
import dev.omnesis.android.ui.models.withRemovedBackend
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.Locale
import java.util.TimeZone

/**
 * The pages behind Settings, Models that are opened from its lists, light and dark, and the main pages at the
 * largest text size. All data is invented.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ModelPagesScreenshotTest {
    private companion object {
        const val TALL = "w411dp-h1500dp-xxhdpi"
        const val TALLEST = "w411dp-h2600dp-xxhdpi"
    }

    private val locale = Locale.getDefault()
    private val zone = TimeZone.getDefault()

    @Before fun fixedDates() {
        Locale.setDefault(Locale.US)
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
    }

    @After fun restoreDates() {
        Locale.setDefault(locale)
        TimeZone.setDefault(zone)
    }

    private val connected = ConnectionState.Connected("d1", "Studio Northstar", listOf("read", "admin"))

    private fun capture(name: String, large: Boolean = false, content: @Composable () -> Unit) {
        for (dark in listOf(false, true)) {
            captureRoboImage(filePath = "src/test/roborazzi/model-pages-$name-${if (dark) "dark" else "light"}.png") {
                val density = LocalDensity.current.density
                CompositionLocalProvider(LocalInspectionMode provides true, LocalDensity provides Density(density, if (large) 2f else 1f)) {
                    OmnesisTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize(), color = OmTheme.colors.bgPrimary) { content() } }
                }
            }
        }
    }

    // Codex

    private val codex = sampleBackendsOverview().inference.codex!!.copy(
        runtime = CodexRuntimeStatus(source = "managed", packageVersion = "0.124.0", version = "0.124.0", supported = true),
        discovery = "app-server",
    )
    private val signingIn = CodexLoginFlow(
        id = "flow-1",
        status = "pending",
        verificationUri = "https://auth.example.com/device",
        userCode = "KXTP-4M9Q",
        expiresAt = "2026-07-03T12:15:00Z",
    )

    @Test fun codex_connected() = capture("codex") { CodexContent(codex) }

    @Test fun codex_signed_out() = capture("codex-signed-out") { CodexContent(CodexBackendStatus()) }

    @Test fun codex_signing_in() = capture("codex-login") { CodexContent(CodexBackendStatus(), flow = signingIn) }

    @Test
    @Config(qualifiers = TALLEST)
    fun codex_signing_in_large_text() = capture("codex-login-large", large = true) { CodexContent(CodexBackendStatus(), flow = signingIn) }

    // Claude Code

    @Test fun claude_code_ready() = capture("claude-code") {
        ClaudeCodeContent(ClaudeCodeBackendStatus(installed = true, status = "ok", loggedIn = true, models = listOf("example-large", "example-small")))
    }

    @Test fun claude_code_signed_out() = capture("claude-code-signed-out") {
        ClaudeCodeContent(ClaudeCodeBackendStatus(installed = true, status = "unreachable", loggedIn = false))
    }

    // A provider's key

    @Test fun provider_key_set() = capture("provider-key") { ProviderKeyContent(sampleCredentials()[0]) }

    @Test fun provider_key_not_set() = capture("provider-key-not-set") {
        ProviderKeyContent(sampleCredentials()[1], notice = BackendsViewModel.Notice(ok = true, text = "Cleared the Example Provider key."))
    }

    // The backends

    private val withAgents = sampleBackendsOverview().let {
        it.copy(
            inference = it.inference.copy(
                claudeCode = ClaudeCodeBackendStatus(installed = true, status = "unreachable", loggedIn = false),
            ),
        )
    }

    @Test
    @Config(qualifiers = TALL)
    fun backends() = capture("backends") { Backends(withAgents) }

    @Test
    @Config(qualifiers = TALLEST)
    fun backends_large_text() = capture("backends-large", large = true) { Backends(withAgents) }

    @Composable
    private fun Backends(overview: ModelsOverview) =
        BackendsContent(Loadable.Content(overview), credentials = sampleCredentials(), onBack = {}, onRetry = {})

    @Test
    @Config(qualifiers = TALL)
    fun backend_tested() = capture("backend-tested") {
        BackendDetailContent("deepseek", sampleBackendDetailRow(), BackendsViewModel.ProbeState.Ok(2), sampleVerifyStates())
    }

    @Test fun backend_unreachable_and_not_removed() = capture("backend-unreachable") {
        BackendDetailContent(
            "studio-local",
            ModelManagement.httpBackends(sampleBackendsOverview()).first { it.key == "studio-local" },
            BackendsViewModel.ProbeState.Fail("connection refused"),
            failure = "Couldn't remove the backend: the gateway did not answer.",
        )
    }

    @Test fun backend_with_only_decisions() = capture("backend-decisions") {
        BackendDetailContent("ollaya", ModelManagement.httpBackends(sampleBackendsOverview()).first { it.key == "ollaya" })
    }

    @Test
    @Config(qualifiers = TALL)
    fun backend_confidential() = capture("backend-confidential") {
        BackendDetailContent("tinfoil", ModelManagement.httpBackends(confidentialBackendsOverview()).first { it.status.isConfidential })
    }

    @Test
    @Config(qualifiers = TALLEST)
    fun backend_large_text() = capture("backend-large", large = true) {
        BackendDetailContent("deepseek", sampleBackendDetailRow(), BackendsViewModel.ProbeState.Ok(2), sampleVerifyStates())
    }

    // Models and the picker

    @Test
    @Config(qualifiers = TALLEST)
    fun models_large_text() = capture("models-large", large = true) {
        ModelsContent(Loadable.Content(confidentialModelsOverview()), connected, onBack = {}, onRetry = {})
    }

    // A chosen model whose backend was removed

    @Test
    @Config(qualifiers = TALL)
    fun models_backend_removed() = capture("models-backend-removed") {
        ModelsContent(
            Loadable.Content(sampleModelsOverview().withRemovedBackend("embedder", "ocr", "decision")),
            connected,
            onBack = {},
            onRetry = {},
        )
    }

    @Test fun picker_backend_removed() = capture("picker-backend-removed") {
        val overview = sampleModelsOverview().withRemovedBackend("ocr")
        ModelPickerContent(cap = overview.capabilities.first { it.role == "ocr" }, overview = overview, currentlyConfigured = true)
    }

    @Test fun decision_backend_removed() = capture("decision-backend-removed") {
        val overview = sampleDecisionOverview().withRemovedBackend("decision")
        DecisionSetupContent(overview.capabilities.first { it.role == "decision" }, overview, DecisionUiState())
    }

    @Test fun picker_says_how_the_last_change_went() = capture("picker-outcome") {
        val overview = sampleModelsOverview()
        ModelPickerContent(
            cap = overview.capabilities.first { it.role == "agent" },
            overview = overview,
            currentlyConfigured = true,
            notice = ModelsViewModel.Notice(ok = false, text = "Couldn't assign the model: the gateway did not answer."),
        )
    }

    @Test
    @Config(qualifiers = TALLEST)
    fun picker_large_text() = capture("picker-large", large = true) {
        val overview = confidentialModelsOverview()
        ModelPickerContent(
            cap = overview.capabilities.first { it.role == "agent" },
            overview = overview,
            currentlyConfigured = true,
            recent = confidentialRecentModels(),
        )
    }

    @Test
    @Config(qualifiers = TALLEST)
    fun picker_local_models_large_text() = capture("picker-local-large", large = true) {
        val overview = sampleModelsOverview()
        ModelPickerContent(
            cap = overview.capabilities.first { it.role == "embedder" },
            overview = overview,
            system = sampleSystemInfo(),
            currentlyConfigured = true,
            previewSelectedBackend = "local",
        )
    }

    @Test
    @Config(qualifiers = TALLEST)
    fun decision_large_text() = capture("decision-large", large = true) {
        val overview = sampleDecisionOverview()
        DecisionSetupContent(overview.capabilities.first { it.role == "decision" }, overview, DecisionUiState())
    }
}
