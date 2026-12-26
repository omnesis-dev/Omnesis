// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import dev.omnesis.android.session.GatewayNotices
import dev.omnesis.android.transport.PermissionCapability
import dev.omnesis.android.transport.PermissionCapabilityState
import dev.omnesis.android.transport.PermissionHealthEntry
import dev.omnesis.android.transport.PermissionHealthSnapshot
import dev.omnesis.android.transport.PermissionRepairAction
import dev.omnesis.android.transport.PermissionRequirement
import dev.omnesis.android.ui.common.NotificationHealthBanner
import dev.omnesis.android.ui.common.PermissionHealthBanner
import dev.omnesis.android.ui.phonesetup.BackgroundSyncingState
import dev.omnesis.android.ui.phonesetup.PhoneSetupSettingsSection
import dev.omnesis.android.ui.phonesetup.PhoneSetupSummary
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.feature.health.ui.HealthSettingsSectionContent
import dev.omnesis.android.feature.health.ui.HealthViewModel
import dev.omnesis.android.feature.health.HealthSyncCoordinator
import dev.omnesis.android.feature.health.di.HealthConnectAvailability
import dev.omnesis.android.feature.photos.ui.PhotosSettingsSectionContent
import dev.omnesis.android.feature.photos.ui.PhotosViewModel
import dev.omnesis.android.feature.photos.PhotosAccess
import dev.omnesis.android.feature.photos.PhotosSyncCoordinator
import dev.omnesis.android.feature.appusage.ui.AppUsageSettingsSectionContent
import dev.omnesis.android.feature.appusage.ui.AppUsageViewModel
import dev.omnesis.android.feature.activitysegments.ui.ActivitySegmentsSettingsSectionContent
import dev.omnesis.android.feature.activitysegments.ui.ActivitySegmentsViewModel
import dev.omnesis.android.ui.settings.AppLanguageMode
import dev.omnesis.android.ui.settings.AppearanceMode
import dev.omnesis.android.ui.settings.LanguagePage
import dev.omnesis.android.ui.settings.SettingsContent
import dev.omnesis.android.ui.settings.SettingsViewModel
import dev.omnesis.android.ui.settings.sampleAppVersion
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h2400dp-xhdpi")
class SettingsHierarchyScreenshotTest {
    private fun capture(dark: Boolean, syncing: Boolean = false, attention: Boolean = false, large: Boolean = false) {
        val variant = listOfNotNull("syncing".takeIf { syncing }, "attention".takeIf { attention }, "large".takeIf { large }, if (dark) "dark" else "light")
        captureRoboImage(filePath = "src/test/roborazzi/settings_hierarchy_${variant.joinToString("_")}.png") {
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalDensity provides Density(LocalDensity.current.density, if (large) 1.6f else 1f),
            ) {
                OmnesisTheme(darkTheme = dark) {
                    SettingsContent(
                        gateway = SettingsViewModel.GatewayInfo("Studio Northstar", "https://gateway.example.com", "dev-example", listOf("read", "admin")),
                        connection = ConnectionState.Connected("dev-example", "Studio Northstar", listOf("read", "admin")), mode = AppearanceMode.SYSTEM,
                        appVersion = sampleAppVersion(), onClose = {}, onSetAppearance = {}, onSaveUrl = { null }, onUnpair = {},
                        languageMode = AppLanguageMode.AUTO, omnesisAccountOffered = true, labAvailable = true, modelsNeedAttention = attention,
                        gatewayNotices = if (attention) GatewayNotices(GatewayNotices.Storage.BLOCKED, "1.5.0") else GatewayNotices(),
                        notices = if (attention) ({ Notices() }) else null,
                        phoneSection = {
                            PhoneSetupSettingsSection(PhoneSetupSummary(on = 2, total = 4), setupReady = true, BackgroundSyncingState.ON, {}, {})
                        },
                        healthSection = {
                            HealthSettingsSectionContent(
                                HealthViewModel.UiState(availability = HealthConnectAvailability.Available, enabled = true, syncing = syncing,
                                    grantedTypePermissions = 22, totalTypePermissions = 22,
                                    lastResult = if (syncing) null else HealthSyncCoordinator.SyncResult.Success(0)),
                                {}, {}, {}, { _, _ -> }, {},
                            )
                        },
                        appUsageSection = { AppUsageSettingsSectionContent(AppUsageViewModel.UiState(), {}, {}, {}, {}) },
                        activitySegmentsSection = { ActivitySegmentsSettingsSectionContent(ActivitySegmentsViewModel.UiState(), {}, {}, {}, {}, {}) },
                        photosSection = {
                            PhotosSettingsSectionContent(PhotosViewModel.UiState(enabled = true, access = PhotosAccess.FULL, hasPermission = true,
                                lastResult = PhotosSyncCoordinator.SyncResult.Success(0)), {}, {}, {}, {})
                        },
                    )
                }
            }
        }
    }
    @Test fun language_choices() = listOf(false to "light", true to "dark").forEach { (dark, suffix) ->
        captureRoboImage(filePath = "src/test/roborazzi/settings_language_$suffix.png") {
            OmnesisTheme(darkTheme = dark) {
                Box(Modifier.background(OmTheme.colors.bgPrimary)) { LanguagePage(AppLanguageMode.FRENCH) {} }
            }
        }
    }

    @Composable
    private fun Notices() {
        NotificationHealthBanner("permission-denied") {}
        val capability = PermissionCapability(
            id = "background",
            label = "Background updates",
            state = PermissionCapabilityState.BACKGROUND_ACCESS_MISSING,
            requirement = PermissionRequirement.OPTIONAL,
            repairAction = PermissionRepairAction.OPEN_SOURCE_SETTINGS,
        )
        val health = PermissionHealthSnapshot(checkedAt = 1, capabilities = listOf(capability))
        PermissionHealthBanner(listOf(PermissionHealthEntry("example:local", health)), { "Example" }) { _, _ -> }
    }

    @Test fun hierarchy_attention_dark() = capture(true, attention = true)
    @Test fun hierarchy_attention_large_light() = capture(false, attention = true, large = true)
    @Test fun hierarchy_light() = capture(false)
    @Test fun hierarchy_dark() = capture(true)
    @Test fun hierarchy_syncing_light() = capture(false, true)
    @Test fun hierarchy_syncing_dark() = capture(true, true)
}
