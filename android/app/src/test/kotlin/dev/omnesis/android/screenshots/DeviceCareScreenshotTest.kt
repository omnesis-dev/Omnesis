// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DeviceCapabilities
import dev.omnesis.android.transport.dto.DeviceCorpusCredential
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.DeviceRelayConsent
import dev.omnesis.android.transport.dto.DeviceRevocationImpact
import dev.omnesis.android.transport.dto.DeviceTlsTrust
import dev.omnesis.android.transport.dto.DeviceUpdateDisposition
import dev.omnesis.android.transport.dto.DoctorCheck
import dev.omnesis.android.transport.dto.DoctorCheckStatus
import dev.omnesis.android.transport.dto.DoctorReport
import dev.omnesis.android.transport.dto.DoctorSummary
import dev.omnesis.android.transport.dto.ManagedInstallation
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.devices.DeviceCard
import dev.omnesis.android.ui.devices.DeviceCareUi
import dev.omnesis.android.ui.devices.DevicesContent
import dev.omnesis.android.ui.devices.DevicesViewModel
import dev.omnesis.android.ui.devices.RevokeDeviceDialog
import dev.omnesis.android.ui.devices.TrustedSignIn
import dev.omnesis.android.ui.devices.UpdateDevicesDialog
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Looking after paired devices: their build, health, trust in the gateway, notifications and revocation. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DeviceCareScreenshotTest {
    /** 2 Mar 2026 10:15 UTC. */
    private val now = 1_772_446_500_000L
    private val hour = 3_600_000L

    private fun both(name: String, content: @Composable () -> Unit) = listOf(false to "light", true to "dark").forEach { (dark, suffix) ->
        captureRoboImage(filePath = "src/test/roborazzi/${name}_$suffix.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    private val studio = DeviceRecord(
        id = "dev-studio", name = "studio-mac", kind = "collector", pairedAt = now - 72 * hour, lastSeenAt = now, online = true,
        capabilities = DeviceCapabilities(hostname = "studio-mac.local"), version = "0.9.2", versionState = "behind",
        updateDisposition = DeviceUpdateDisposition("update"),
    )

    @Test fun list_with_updates_and_trouble() = both("devices_care_list") {
        val devices = listOf(
            studio,
            studio.copy(id = "dev-attic", name = "attic-pi", versionState = "current", version = "0.10.0", updateDisposition = null),
            studio.copy(id = "dev-loft", name = "loft-nuc", updateState = "dispatched", desiredVersion = "0.10.0", updateDisposition = null),
            studio.copy(id = "dev-old", name = "old-laptop", version = "0.5.0", versionState = "unsupported", updateDisposition = null),
        )
        DevicesContent(
            devices = Loadable.Content(devices),
            tokens = emptyMap(),
            notice = DevicesViewModel.Notice(
                true,
                "Update sent to loft-nuc. The version on each device’s card changes once it has restarted.",
            ),
            care = DeviceCareUi(target = "0.10.0", health = emptyMap()),
            onBack = {}, onRetry = {},
        )
    }

    @Composable
    private fun Card(content: @Composable () -> Unit) {
        Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary).padding(OmSpacing.lg)) { content() }
    }

    @Test fun health_report() = both("device_care_health") {
        val report = DoctorReport(
            ok = false, summary = DoctorSummary(errors = 1, warnings = 1),
            checks = listOf(
                DoctorCheck("node", "Runtime", DoctorCheckStatus.Pass, "Node 24.22.1"),
                DoctorCheck("disk", "Runtime", DoctorCheckStatus.Warn, "4 GB free on the data disk", "Free some space before the next sync."),
                DoctorCheck("access", "Permissions", DoctorCheckStatus.Fail, "Full Disk Access is off", "Turn it on, then run `omnesis doctor`."),
                DoctorCheck("keyring", "Permissions", DoctorCheckStatus.NotApplicable, "No keyring on this device"),
            ),
        )
        Card {
            DeviceCard(
                device = studio, tokens = Loadable.Content(emptyList()), startExpanded = true, now = now, onUpdate = {},
                health = DeviceDoctorEntry(studio.id, state = DeviceDoctorState.Complete, completedAt = "2026-03-02T09:15:00Z", report = report),
            )
        }
    }

    @Test fun phone_with_relay_and_a_pinned_certificate() = both("device_care_phone") {
        val phone = DeviceRecord(
            id = "dev-phone", name = "Maya's Phone", kind = "ios", pairedAt = now - 72 * hour, lastSeenAt = now - hour, online = false,
            version = "0.9.2", pushTransport = "relay", relayConsent = DeviceRelayConsent("org.example.app", now - 48 * hour),
            tlsTrust = DeviceTlsTrust("pinned-renews", renewsAt = "2026-06-11T00:00:00Z", remedy = "Repair it with `omnesis devices repair`."),
        )
        Card {
            DeviceCard(
                device = phone, tokens = Loadable.Content(emptyList()), startExpanded = true, now = now,
                health = DeviceDoctorEntry(phone.id, state = DeviceDoctorState.NotApplicable, detail = "Phones have no health checks to run."),
            )
        }
    }

    @Test fun waiting_and_kept_by_another_program() = both("device_care_managed") {
        val token = TokenRecord(id = "t", deviceId = studio.id, name = "initial", scopes = listOf("write:*"), createdAt = now - 72 * hour)
        Card {
            DeviceCard(
                device = studio.copy(online = false, updateState = "failed", updateDetail = "No space left on the disk.", desiredVersion = "0.10.0"),
                tokens = Loadable.Content(listOf(token)), startExpanded = true, now = now,
                health = DeviceDoctorEntry(studio.id, state = DeviceDoctorState.Pending, online = false),
                managed = ManagedInstallation(managerId = "omnesis-desktop", by = "Omnesis"),
            )
        }
    }

    @Test fun confirming_updates() = both("devices_care_update") {
        UpdateDevicesDialog(listOf(studio, studio.copy(id = "b", name = "attic-pi", online = false, version = null)), "0.10.0", {}, {})
    }

    @Test fun revoking_an_agent_that_signed_in() = both("devices_care_revoke") {
        val impact = DeviceRevocationImpact("a".repeat(64), listOf(DeviceCorpusCredential("Northstar Agent", "Laptop")))
        RevokeDeviceDialog(
            studio.copy(name = "northstar", kind = "agent", revocationImpact = impact),
            TrustedSignIn("s1", R.string.device_care_sign_in_passkey), {}, {},
        )
    }
}
