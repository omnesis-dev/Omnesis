// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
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
import dev.omnesis.android.ui.settings.AppearanceMode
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
    private fun capture(dark: Boolean, syncing: Boolean = false) {
        captureRoboImage(filePath = "src/test/roborazzi/settings_hierarchy_${if (syncing) "syncing_" else ""}${if (dark) "dark" else "light"}.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    SettingsContent(
                        gateway = SettingsViewModel.GatewayInfo("Studio Northstar", "https://gateway.example.com", "dev-example", listOf("read", "admin")),
                        connection = ConnectionState.Disconnected, mode = AppearanceMode.SYSTEM,
                        appVersion = sampleAppVersion(), onClose = {}, onSetAppearance = {}, onSaveUrl = { null }, onUnpair = {},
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
    @Test fun hierarchy_light() = capture(false)
    @Test fun hierarchy_dark() = capture(true)
    @Test fun hierarchy_syncing_light() = capture(false, true)
    @Test fun hierarchy_syncing_dark() = capture(true, true)
}
