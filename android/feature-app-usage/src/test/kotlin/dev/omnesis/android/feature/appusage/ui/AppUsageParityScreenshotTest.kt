// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.appusage.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.feature.appusage.AppUsageSyncCoordinator
import dev.omnesis.android.transport.dto.SourceSyncStatus
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import dev.omnesis.android.transport.SyncPassProgress

/**
 * Render-review screenshots for the App Usage settings section across its
 * lifecycle (disabled hero, enabled, syncing, access-revoked, membership
 * refused, error), light + dark. All fixture data is invented (privacy rule), never sourced from the
 * corpus.
 *
 *   ./gradlew :feature-app-usage:recordRoborazziDebug   ->   feature-app-usage/build/outputs/roborazzi/
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class AppUsageParityScreenshotTest {

    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    private fun section(state: AppUsageViewModel.UiState, showDetails: Boolean = false): @Composable () -> Unit = {
        Box(
            Modifier
                .fillMaxWidth()
                .background(OmTheme.colors.bgPrimary)
                .padding(OmSpacing.lg),
        ) {
            AppUsageSettingsSectionContent(
                state = state,
                showDetails = showDetails,
                onSetUp = {},
                onSyncNow = {},
                onOpenSettings = {},
                onDisable = {},
            )
        }
    }

    private fun enabledState() = AppUsageViewModel.UiState(
        enabled = true,
        hasUsageAccess = true,
        lastResult = AppUsageSyncCoordinator.SyncResult.Success(42),
    )

    @Test
    @Config(sdk = [34], qualifiers = "w411dp-h2400dp-xhdpi")
    fun manage_light() = capture("app_usage_manage_light", dark = false) {
        section(enabledState(), showDetails = true)()
    }

    @Test
    @Config(sdk = [34], qualifiers = "w411dp-h2400dp-xhdpi")
    fun manage_dark() = capture("app_usage_manage_dark", dark = true) {
        section(enabledState(), showDetails = true)()
    }

    @Test
    fun settings_disabled_light() =
        capture("app_usage_settings_disabled_light", dark = false) {
            section(AppUsageViewModel.UiState())()
        }

    @Test
    fun settings_disabled_dark() =
        capture("app_usage_settings_disabled_dark", dark = true) {
            section(AppUsageViewModel.UiState())()
        }

    @Test
    fun settings_enabled_light() =
        capture("app_usage_settings_enabled_light", dark = false) {
            section(enabledState())()
        }

    @Test
    fun settings_enabled_dark() =
        capture("app_usage_settings_enabled_dark", dark = true) {
            section(enabledState())()
        }

    @Test
    fun settings_authoritative_success_light() =
        capture("app_usage_settings_authoritative_success_light", dark = false) {
            section(enabledState().copy(lastResult = null, authoritativeStatus = SourceSyncStatus("android-app-usage:local", state = "synced")))()
        }

    @Test
    fun settings_authoritative_success_dark() =
        capture("app_usage_settings_authoritative_success_dark", dark = true) {
            section(enabledState().copy(lastResult = null, authoritativeStatus = SourceSyncStatus("android-app-usage:local", state = "synced")))()
        }

    @Test
    fun settings_syncing_light() =
        capture("app_usage_settings_syncing_light", dark = false) {
            section(enabledState().copy(syncing = true, lastResult = null))()
        }

    @Test
    fun settings_syncing_dark() =
        capture("app_usage_settings_syncing_dark", dark = true) {
            section(enabledState().copy(syncing = true, lastResult = null))()
        }

    @Test
    fun settings_no_access_dark() =
        capture("app_usage_settings_no_access_dark", dark = true) {
            section(enabledState().copy(hasUsageAccess = false))()
        }

    // --- membership refusal (the gateway will not have this phone host it) ---

    /**
     * The switch is back off and the reason stands above the opt-in card. The
     * copy is a full-length sentence `SourceMembership.Outcome.Refused.explain()`
     * produces, so the golden covers the notice wrapping rather than a line
     * that happens to fit.
     */
    private fun refusedState() = AppUsageViewModel.UiState(
        membershipRefusal =
            "Another device already syncs that source, and it takes one host at a time. " +
                "Turned it back off on this phone.",
    )

    @Test
    fun settings_membership_refused_light() =
        capture("app_usage_settings_membership_refused_light", dark = false) {
            section(refusedState())()
        }

    @Test
    fun settings_membership_refused_dark() =
        capture("app_usage_settings_membership_refused_dark", dark = true) {
            section(refusedState())()
        }

    @Test
    fun settings_error_dark() =
        capture("app_usage_settings_error_dark", dark = true) {
            section(
                enabledState().copy(
                    lastResult = AppUsageSyncCoordinator.SyncResult.NeedsAttention("authentication failed — re-pair this device"),
                ),
            )()
        }

    @Test
    fun settings_progress_indeterminate_light() =
        capture("app_usage_settings_progress_indeterminate_light", dark = false) {
            section(enabledState().copy(lastResult = null, pass = SyncPassProgress("reading-events", "Reading app usage", processed = 1_204)))()
        }

    @Test
    fun settings_progress_indeterminate_dark() =
        capture("app_usage_settings_progress_indeterminate_dark", dark = true) {
            section(enabledState().copy(lastResult = null, pass = SyncPassProgress("reading-events", "Reading app usage", processed = 1_204)))()
        }
}
