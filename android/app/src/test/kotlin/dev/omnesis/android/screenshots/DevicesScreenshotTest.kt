// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DeviceCapabilities
import dev.omnesis.android.transport.dto.DeviceForgetData
import dev.omnesis.android.transport.dto.DeviceForgetImpact
import dev.omnesis.android.transport.dto.DeviceForgetSourceImpact
import dev.omnesis.android.ui.devices.ForgetDeviceDialog
import dev.omnesis.android.sources.SourceCatalog
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import coil.Coil
import coil.memory.MemoryCache
import android.graphics.BitmapFactory
import android.util.Base64
import dev.omnesis.android.transport.dto.SourceMetaEntry
import kotlinx.coroutines.runBlocking
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.AwayFromHomeHint
import dev.omnesis.android.transport.dto.PairingAddressOption
import dev.omnesis.android.transport.dto.PairingAddressPlan
import dev.omnesis.android.transport.dto.PairingCertificatePin
import dev.omnesis.android.transport.dto.BrowserCertificateVerdict
import dev.omnesis.android.transport.dto.PendingPairing
import dev.omnesis.android.transport.dto.AgentIntegrationCapability
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.devices.DevicePage
import dev.omnesis.android.ui.devices.DevicesContent
import dev.omnesis.android.ui.devices.DevicesViewModel
import dev.omnesis.android.ui.devices.PairDeviceContent
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Pixel-parity screenshots for the read-only device-management viewer, the
 * Android analogue of the iOS `54-devices-list` /
 * `54b-devices-empty` / `55-device-card-expanded` snapshots. Robolectric +
 * Roborazzi. All sample data is invented (privacy rule), never from the corpus.
 *
 *   ./gradlew :app:recordRoborazziDebug   ->   app/build/outputs/roborazzi/
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DevicesScreenshotTest {

    private companion object {
        // Wall-clock "now" captured once per fixture build. Recent timestamps are
        // small offsets from this, and each DevicePage is rendered at this same
        // instant (`now = NOW`), so TimeFormat.relative() buckets them stably
        // ("just now", "Nm/Nh/Nd ago") however long the suite takes to reach it.
        val NOW: Long = System.currentTimeMillis()

        // Fixed absolute epochs for the "older than 7 days" timestamps, which
        // TimeFormat.relative() renders as an absolute "d MMM yyyy, HH:mm" date.
        // Pinning them keeps that rendered date byte-identical across the record
        // and verify runs (a NOW-relative value would tick its minute and flake
        // the verifyRoborazziDebug lane). Invented dates, not corpus-derived.
        // 2 Mar 2026 10:15 UTC and 18 Feb 2026 14:30 UTC.
        const val OLD_EPOCH: Long = 1_772_446_500_000L
        const val OLD_EPOCH_2: Long = 1_771_424_400_000L
    }

    private fun capture(name: String, dark: Boolean, inspection: Boolean = true, content: @Composable () -> Unit) {
        if (!inspection) {
            val context = ApplicationProvider.getApplicationContext<Context>()
            val cache = requireNotNull(Coil.imageLoader(context).memoryCache)
            // Seed the real provider bytes synchronously; Coil's main-looper lifecycle
            // is covered separately from the dialog layout snapshots.
            forgetImpact.sources.forEach { source ->
                val art = requireNotNull(forgetCatalog.iconModel(source.id).imageData)
                val bytes = Base64.decode(art.substringAfter(","), Base64.DEFAULT)
                val bitmap = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size))
                cache[MemoryCache.Key(art)] = MemoryCache.Value(bitmap)
            }
        }
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides inspection) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    // A collector (live, hostname), a phone without a live socket, and an external-agent
    // integration — mirrors the iOS device fixtures.
    //
    // Determinism note: these are tracked goldens that verifyRoborazziDebug
    // compares against in CI. TimeFormat.relative() buckets a delta into
    // "just now" / "Nm ago" / "Nh ago" / "Nd ago" for anything < 7 days, then
    // falls through to an ABSOLUTE "d MMM yyyy, HH:mm" date for older ones.
    //   - Recent timestamps are offsets from the live wall clock (NOW): the
    //     delta is constant run-to-run, so the relative bucket is stable.
    //   - Timestamps older than 7 days render as an absolute date whose minute
    //     would tick between the record and the verify run if it tracked NOW, so
    //     those are pinned to a FIXED epoch (OLD_EPOCH) → a stable absolute date.
    private fun devices(): List<DeviceRecord> = listOf(
        DeviceRecord(
            id = "dev-collector-1",
            name = "Studio Desktop",
            kind = "collector",
            pairedAt = OLD_EPOCH, // > 7d → absolute date; pinned for stability
            lastSeenAt = NOW - 45_000L, // "just now"
            capabilities = DeviceCapabilities(hostname = "studio-desktop.local"),
            online = true,
        ),
        DeviceRecord(
            id = "dev-android-1",
            name = "Maya's Phone",
            kind = "android",
            pairedAt = NOW - 86_400_000L * 5, // "5d ago"
            lastSeenAt = NOW - 600_000L, // "10m ago"
            online = false,
        ),
        DeviceRecord(
            id = "dev-agent-1",
            name = "Northstar Agent",
            kind = "agent",
            pairedAt = NOW - 86_400_000L * 2, // "2d ago"
            lastSeenAt = NOW - 120_000L, // "2m ago"
            capabilities = DeviceCapabilities(
                agentIntegration = AgentIntegrationCapability(
                    harness = "openclaw",
                    maxConcurrentRuns = 2,
                ),
            ),
            online = true,
        ),
    )

    // A laptop CLI whose access was revoked: the row and its sources stay, so
    // it renders with a revoked status line and the repair and forget actions. Every timestamp is older than 7 days → pinned
    // absolute dates, stable across record and verify.
    private fun revokedDevice(): DeviceRecord = DeviceRecord(
        id = "dev-cli-old",
        name = "Old Laptop CLI",
        kind = "cli",
        pairedAt = OLD_EPOCH_2,
        lastSeenAt = OLD_EPOCH,
        capabilities = DeviceCapabilities(hostname = "old-laptop.local"),
        online = false,
        revokedAt = OLD_EPOCH,
    )

    private fun tokens(): Map<String, Loadable<List<TokenRecord>>> = mapOf(
        "dev-collector-1" to Loadable.Content(
            listOf(
                TokenRecord(
                    id = "tok-1",
                    deviceId = "dev-collector-1",
                    name = "initial",
                    scopes = listOf("admin", "write:*"),
                    createdAt = OLD_EPOCH, // > 7d → absolute date; pinned
                    lastUsedAt = NOW - 45_000L, // "just now"
                ),
                TokenRecord(
                    id = "tok-2",
                    deviceId = "dev-collector-1",
                    name = null,
                    scopes = listOf("read"),
                    createdAt = OLD_EPOCH_2, // > 7d → absolute date; pinned
                    lastUsedAt = null, // "never"
                ),
            ),
        ),
    )

    @Test
    fun devices_list_dark() = capture("devices_list_dark", dark = true) {
        DevicesContent(devices = Loadable.Content(devices()), tokens = tokens(), onBack = {}, onRetry = {})
    }

    @Test
    fun devices_list_light() = capture("devices_list_light", dark = false) {
        DevicesContent(devices = Loadable.Content(devices()), tokens = tokens(), onBack = {}, onRetry = {})
    }

    @Test
    fun devices_list_this_device_dark() = capture("devices_list_this_device_dark", dark = true) {
        // The current device has its own group first, then those online now.
        DevicesContent(
            devices = Loadable.Content(devices()),
            // Deliberately pin the phone fixture with no live socket: rendering this
            // active app as inactive was the reported regression.
            thisDeviceId = "dev-android-1",
            tokens = tokens(),
            onBack = {},
            onRetry = {},
        )
    }

    @Test
    fun devices_list_revoked_dark() = capture("devices_list_revoked_dark", dark = true) {
        // A revoked device sits in a group of its own at the end, never among those online.
        DevicesContent(
            devices = Loadable.Content(devices() + revokedDevice()),
            thisDeviceId = "dev-android-1",
            tokens = tokens(),
            onBack = {},
            onRetry = {},
        )
    }

    @Test
    fun devices_forget_refused_dark() = capture("devices_forget_refused_dark", dark = true) {
        // The gateway refused to forget a device that still hosts sources. The
        // refusal is on the device's page, where forgetting it was asked for.
        // The copy names a remedy this phone actually offers.
        DevicesContent(
            devices = Loadable.Content(devices() + revokedDevice()),
            thisDeviceId = "dev-android-1",
            tokens = tokens(),
            notice = DevicesViewModel.Notice(
                ok = false,
                text = "This device still hosts sources. Remove them from the Sources screen first, then forget it.",
                deviceId = revokedDevice().id,
            ),
            focusedDeviceId = revokedDevice().id,
            onBack = {},
            onRetry = {},
        )
    }

    // Rasterized provider-owned Lucide glyphs from providers/apple/src/icons.ts (ISC; TRADEMARKS.md).
    private val forgetCatalog = SourceCatalog().apply {
        runBlocking {
            load({ emptyList() }, {
                mapOf(
                    "apple-notes" to SourceMetaEntry(label = "Apple Notes", icon =
                        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAABmJLR0QA/wD/AP+gvaeTAAADkElEQV"
                            + "Roge2ay2tTURCHv+nDJ7SC+EDFoiAVRRdNfOBOUdDSRRGttUWtbiyoKxH8M1yJClJQ66PVhaAVRHBlaU0i0lbQleCjKy0UFeujGR"
                            + "e5ae69zbk5MbmJQn5QOGeYe+eb9syZc5JCReWV5HLQQeYzh1NAJ7ARqC0g3huENokwYow3zBqqOIvQDDQA34A4wlWauCVC0joBjb"
                            + "MaeARsKADaK+GRRGjOGi9BG0oPsMDw7BOUAxJlMm2qMsXRQeZTbPgAaZwOlJuY4AGU3UC/aobbmICzbIoN/wY4P4srTgdwDai2eM"
                            + "ceErSnJzUBjh2emXCP35yUbXy2Y7WTAf43ymkW0MNPGpjmGrA98xAngJspLPOLp4C5LtMSifKpJPDQIVH6Z/xiNCK8dvlMSpRFEL"
                            + "SEvPAUHT7GYSzgU8F573t8YXoQlEBo0hiHEa5jAw8gHPdZ3qYHMzWgCVpQLgMrsgaNo85wHOGkRHhQCniNcxDlgtfIw/RQXI4fgJ"
                            + "WWHB8lyqp8wOEv4VPF6t5svpJkg2xNLauSLaG84RO0MRt+GqUrDQ/uBIRuYNyCZdzxLRxe6DTCK72z4OGobOGe2zdoG1WPYzT3uc"
                            + "nwnp3AYx9MCj5CnzW8ckS2cMvvH+oSclr+RUKCh7BrIMZ2YL0Hxgx/KF94CDuBat+pU7kbAH+DPOEh7D6gtPgs97O892BWeKFLos"
                            + "HwEGIf0CFWUcM7V4xpfrJUdjAx4xOj3dmdvDWS+s3ftgEJOo0Wplr2oZ6da0h2MKHDLKaGvSitwH68yzgveHAnIHQHLSGX7PqAzr"
                            + "p1zdMEz1C2oVnP/XnDQ4h9QONMAnWW7r8QjkiEO/nEgHB3Ic3tAsAYsMsPrwk2a4IB52ez6eHwaiB11j+Txa7AS4QB4AFNDItkSV"
                            + "bpAxqd2Vq8/WRG4SVQzzkmSQLHHMtTYIAqBqTJ6szVaBh7lNlGc/QBlwq6D9jKtgYzNaBcIjc8wArH959QWa6UxVRJ7gNhKvT7wN"
                            + "8q/xr4T1VJoNwq+edCxValD5RblT4Qlip9APjhnugLloTMkon1nOU+03eTb1ACrzyzJFd0iGUFcFlJh1hGNZc9RmHM5B90oekFml"
                            + "zzVmpo1XhhgFby389Sn9hllfkv8IWLYM68hBqh3tx3jAnITqZI0kx5kxglSYus89ajW7n/1eAp86ijmySdCJvwffkXgqYQRlF6qe"
                            + "dSEHxF/4L+AJRFZa5O9qYGAAAAAElFTkSuQmCC"
                    ),
                    "apple-reminders" to SourceMetaEntry(label = "Apple Reminders", icon =
                        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAABmJLR0QA/wD/AP+gvaeTAAABbUlEQV"
                            + "Roge2XzUrEMBRGT8o8RfGR3IhiEQZ0p9AZX8Yp6H7EURQ3PlOfwpm4aLGtSX9jaGDu2TUJt99Nb5PvgiAIgnDMKNcAesMZik3xwK"
                            + "1a8fVn/hTFExA7viq3xY9cIuqMBMUbhbgYxaOxqBhzFU9b/MkJ6IwE2AILF1WuTEqgRfw3mrW5mDsgn6SuSV7GamD8A7WahQP3as"
                            + "1HY75NPCxVyus/CB2F+QWqmo2J2JWCgfDEQ3/9LoCtzn6fgxIPthJ64JyIHaZQLGOzioeWe2DACROEeOi4yDqSCEY89NzEOuMCeK"
                            + "FKYg9cq5Rn38KG0mslGlbBcqwKx46zG+0jaDc6iFDdaCj4T8CzGxXmxntP7BundtDwS8UpceIuazjSE9eG7T2xZ4zdc+qJV3x61G"
                            + "pFemKkJ3bDe088ixsthS2pdr7OuJ2fy42WAq9oJrEHbuYumzqd94BKeUdzSeEmcw4koxt6caOCIAiCR34AK36ov59pDroAAAAASU"
                            + "VORK5CYII="
                    ),
                )
            })
        }
    }

    private val forgetImpact = DeviceForgetImpact(
        listOf(
            DeviceForgetSourceImpact("apple-notes:local", "apple-notes", "replicated", 1, "none"),
            DeviceForgetSourceImpact("apple-reminders:local", "apple-reminders", "replicated", 1, "none"),
        ),
        "preview-device-impact",
    )

    @Test
    fun devices_forget_keep_dark() = capture("devices_forget_keep_dark", dark = true, inspection = false) {
        ForgetDeviceDialog(DevicesViewModel.ForgetState(revokedDevice(), forgetImpact, loading = false), {}, {}, {}, sourceLabel = forgetCatalog::label, sourceIcon = forgetCatalog::iconModel)
    }

    @Test
    fun devices_forget_keep_light() = capture("devices_forget_keep_light", dark = false, inspection = false) {
        ForgetDeviceDialog(DevicesViewModel.ForgetState(revokedDevice(), forgetImpact, loading = false), {}, {}, {}, sourceLabel = forgetCatalog::label, sourceIcon = forgetCatalog::iconModel)
    }

    @Test
    fun devices_forget_delete_dark() = capture("devices_forget_delete_dark", dark = true, inspection = false) {
        ForgetDeviceDialog(DevicesViewModel.ForgetState(revokedDevice(), forgetImpact, loading = false), {}, {}, {}, initialData = DeviceForgetData.Delete, sourceLabel = forgetCatalog::label, sourceIcon = forgetCatalog::iconModel)
    }

    @Test
    fun devices_forget_delete_light() = capture("devices_forget_delete_light", dark = false, inspection = false) {
        ForgetDeviceDialog(DevicesViewModel.ForgetState(revokedDevice(), forgetImpact, loading = false), {}, {}, {}, initialData = DeviceForgetData.Delete, sourceLabel = forgetCatalog::label, sourceIcon = forgetCatalog::iconModel)
    }

    @Test
    fun devices_empty_dark() = capture("devices_empty_dark", dark = true) {
        DevicesContent(devices = Loadable.Content(emptyList()), tokens = emptyMap(), onBack = {}, onRetry = {})
    }

    @Test
    fun device_card_expanded_dark() = capture("device_card_expanded_dark", dark = true) {
        DevicePage(
            device = devices()[0],
            tokens = tokens()["dev-collector-1"],
            advanced = true,
            now = NOW,
        )
    }

    @Test
    fun device_card_no_tokens_dark() = capture("device_card_no_tokens_dark", dark = true) {
        DevicePage(
            device = devices()[2],
            tokens = Loadable.Content(emptyList()),
            advanced = true,
            now = NOW,
        )
    }

    @Test
    fun device_card_loading_dark() = capture("device_card_loading_dark", dark = true) {
        // The tokens have not been read yet: a row that says so stands in for them.
        DevicePage(
            device = devices()[1],
            tokens = Loadable.Loading,
            advanced = true,
            now = NOW,
        )
    }

    @Test
    fun device_card_revoked_dark() = capture("device_card_revoked_dark", dark = true) {
        DevicePage(device = revokedDevice(), tokens = Loadable.Content(emptyList()), advanced = true, now = NOW)
    }

    @Test
    fun device_card_revoked_light() = capture("device_card_revoked_light", dark = false) {
        DevicePage(device = revokedDevice(), tokens = Loadable.Content(emptyList()), advanced = true, now = NOW)
    }

    // --- Pair-a-device sheet ------------------------------------------------

    // The form is the kind picker and the generate action only: the gateway
    // grants each kind its canonical scopes.
    @Test
    fun pair_form_dark() = capture("pair_form_dark", dark = true) {
        ThemedSurface { pairForm() }
    }

    @Test
    fun pair_form_light() = capture("pair_form_light", dark = false) {
        ThemedSurface { pairForm() }
    }

    @Composable
    private fun pairForm() {
        PairDeviceContent(
            pending = null,
            kind = null,
            qrPayload = null,
            qrError = null,
            submitting = false,
            error = null,
            onPair = {},
        )
    }

    @Test
    fun repair_form_dark() = capture("repair_form_dark", dark = true) {
        ThemedSurface { repairForm() }
    }

    @Test
    fun repair_form_light() = capture("repair_form_light", dark = false) {
        ThemedSurface { repairForm() }
    }

    @Composable
    private fun repairForm() {
        PairDeviceContent(
            pending = null,
            kind = null,
            qrPayload = null,
            qrError = null,
            submitting = false,
            error = null,
            onPair = {},
            repairTarget = devices()[1],
        )
    }

    // What the gateway answers for an iPhone: every label, summary and reason below is its own text.
    private val tailscaleName = PairingAddressOption(
        "https://gateway.tail1234.ts.net:7600", "gateway.tail1234.ts.net", "Tailscale name", usable = true,
        summary = "Works at home and away, as long as Tailscale is connected on the phone.", reach = "tailnet", systemTrust = true,
    )
    private val lanAddress = PairingAddressOption(
        "https://192.168.1.20:7600", "192.168.1.20", "Local network", usable = true,
        summary = "Works only while the phone is on the same network as the gateway, such as your home Wi-Fi.", reach = "local-network",
    )
    private val omnesisAddress = PairingAddressOption(
        "https://g-7f3a91.relay.example.com", "g-7f3a91.relay.example.com", "Omnesis address", usable = true,
        summary = "Works from anywhere. Needs remote access to stay on.", reach = "anywhere", kind = "relay",
    )
    private val tailscaleIp = PairingAddressOption(
        "https://100.64.0.7:7600", "100.64.0.7", "Tailscale IP", usable = false,
        reason = "iPhones can't use the gateway's Tailscale IP address: its certificate covers the name gateway.tail1234.ts.net, " +
            "which works at home and away while Tailscale is connected on the phone.",
    )

    @Composable
    private fun pairResult(plan: PairingAddressPlan, selected: PairingAddressOption?, expanded: Boolean = true) {
        PairDeviceContent(
            pending = PendingPairing(pairingCode = "7K3M-9QX2", expiresAt = NOW + 540_000L),
            kind = "ios",
            qrPayload = selected?.let { "{\"v\":4,\"gatewayUrl\":\"${it.gatewayUrl}\",\"pairingCode\":\"7K3M-9QX2\",\"tls\":{\"mode\":\"system\"}}" },
            qrError = null,
            submitting = false,
            error = null,
            onPair = {},
            addressPlan = plan,
            selectedUrl = selected?.gatewayUrl,
            expanded = expanded,
        )
    }

    /** As the sheet opens: the QR, where the address works, and both disclosures closed. */
    @Test
    @Config(qualifiers = "w411dp-h1300dp-xxhdpi")
    fun pair_addresses_collapsed_dark() = capture("pair_addresses_collapsed_dark", dark = true) {
        ThemedSurface {
            pairResult(
                PairingAddressPlan("ios", listOf(omnesisAddress, tailscaleName, lanAddress, tailscaleIp), recommendedUrl = omnesisAddress.gatewayUrl),
                omnesisAddress,
                expanded = false,
            )
        }
    }

    @Test
    fun pair_result_relay_dark() = capture("pair_result_relay_dark", dark = true) {
        ThemedSurface {
            pairResult(PairingAddressPlan("ios", listOf(tailscaleName), recommendedUrl = tailscaleName.gatewayUrl), tailscaleName)
        }
    }

    /** A Tailscale name, a LAN address and the Omnesis address to choose from, and one this phone is refused. */
    @Composable
    private fun pairAddresses() = pairResult(
        PairingAddressPlan("ios", listOf(omnesisAddress, tailscaleName, lanAddress, tailscaleIp), recommendedUrl = omnesisAddress.gatewayUrl),
        omnesisAddress,
    )

    @Test
    @Config(qualifiers = "w411dp-h1300dp-xxhdpi")
    fun pair_addresses_light() = capture("pair_addresses_light", dark = false) { ThemedSurface { pairAddresses() } }

    @Test
    @Config(qualifiers = "w411dp-h1300dp-xxhdpi")
    fun pair_addresses_dark() = capture("pair_addresses_dark", dark = true) { ThemedSurface { pairAddresses() } }

    /** Only the home network is offered, so the screen says how to reach the gateway away from home. */
    @Test
    @Config(qualifiers = "w411dp-h1300dp-xxhdpi")
    fun pair_addresses_home_only_light() = capture("pair_addresses_home_only_light", dark = false) {
        ThemedSurface {
            pairResult(
                PairingAddressPlan("ios", listOf(lanAddress, tailscaleIp), recommendedUrl = lanAddress.gatewayUrl, awayFromHome = AwayFromHomeHint(onTailnet = true, tailscaleName = "gateway.tail1234.ts.net")),
                lanAddress,
            )
        }
    }

    @Test
    fun repair_result_relay_dark() = capture("repair_result_relay_dark", dark = true) {
        ThemedSurface { repairResult() }
    }

    @Test
    fun repair_result_relay_light() = capture("repair_result_relay_light", dark = false) {
        ThemedSurface { repairResult() }
    }

    @Composable
    private fun repairResult() {
        PairDeviceContent(
            pending = PendingPairing(pairingCode = "7K3M-9QX2", expiresAt = NOW + 540_000L),
            kind = "android",
            qrPayload = "{\"v\":4,\"gatewayUrl\":\"https://gateway.example:7600\",\"pairingCode\":\"7K3M-9QX2\",\"tls\":{\"mode\":\"system\"}}",
            qrError = null,
            submitting = false,
            error = null,
            onPair = {},
            repairTarget = devices()[1],
            addressPlan = PairingAddressPlan(
                "android",
                listOf(PairingAddressOption("https://gateway.example:7600", "gateway.example", "Public address", usable = true, summary = "Works wherever the phone can reach gateway.example.", reach = "anywhere", systemTrust = true)),
                recommendedUrl = "https://gateway.example:7600",
            ),
            selectedUrl = "https://gateway.example:7600",
        )
    }

    @Test
    fun pair_agent_result_relay_light() = capture("pair_agent_result_relay_light", dark = false) {
        ThemedSurface { agentPairResult() }
    }

    @Test
    fun pair_agent_result_relay_dark() = capture("pair_agent_result_relay_dark", dark = true) {
        ThemedSurface { agentPairResult() }
    }

    /** The agent's commands name the gateway's recommended address; the other one is a tap away. */
    @Composable
    private fun agentPairResult() {
        val agentLan = lanAddress.copy(summary = "Works only while the device is on the same network as the gateway, such as your home Wi-Fi.")
        val agentTailscale = tailscaleName.copy(summary = "Works at home and away, as long as Tailscale is connected on the device.")
        PairDeviceContent(
            pending = PendingPairing(
                pairingCode = "FICTION-2486",
                expiresAt = NOW + 540_000L,
            ),
            kind = "agent",
            qrPayload = null,
            qrError = null,
            submitting = false,
            error = null,
            onPair = {},
            addressPlan = PairingAddressPlan(null, listOf(agentTailscale, agentLan), recommendedUrl = agentTailscale.gatewayUrl),
            selectedUrl = agentTailscale.gatewayUrl,
            expanded = true,
        )
    }

    private val untrustedCertificate = BrowserCertificateVerdict(
        status = "untrusted",
        title = "The Chrome extension cannot connect to this gateway",
        message = "The gateway serves a self-signed certificate, and the extension cannot click through a certificate warning the way a browser tab can.",
        remedy = "Run `omnesis tls provision` on the gateway host, then pair again.",
        docsUrl = "https://omnesis.dev/docs/setup#browser-extension",
    )

    /** A device that scans nothing gets the steps for the chosen address. */
    @Composable
    private fun stepsPairResult(
        kind: String,
        certificate: BrowserCertificateVerdict? = null,
        plan: PairingAddressPlan = PairingAddressPlan(null, listOf(tailscaleName, lanAddress), recommendedUrl = tailscaleName.gatewayUrl),
    ) {
        ThemedSurface {
            PairDeviceContent(
                pending = PendingPairing(pairingCode = "FICTION-2486", expiresAt = NOW + 540_000L, browserCertificate = certificate),
                kind = kind,
                qrPayload = null,
                qrError = null,
                submitting = false,
                error = null,
                onPair = {},
                addressPlan = plan,
                selectedUrl = plan.recommendedUrl,
                gatewayUrl = "https://gateway.example",
                levelName = "Research assistant",
            )
        }
    }

    /** The gateway's own certificate at a home address: every command carries what it is trusted by. */
    private val pinnedPlan = lanAddress.copy(
        summary = "Works only while the device is on the same network as the gateway, such as your home Wi-Fi.",
        certificatePin = PairingCertificatePin("sha256:4F:1A:2B:3C", "sha256//ZmljdGlvbmFsLWtleQ=="),
    ).let { PairingAddressPlan(null, listOf(it), recommendedUrl = it.gatewayUrl) }

    private val refusedPlan = PairingAddressPlan(
        null, listOf(lanAddress.copy(usable = false, summary = null, reason = "The gateway's certificate does not name this address.")),
    )

    @Test
    fun pair_cli_pinned_light() = capture("pair_cli_pinned_light", dark = false) { stepsPairResult("cli", plan = pinnedPlan) }

    @Test
    fun pair_cli_pinned_dark() = capture("pair_cli_pinned_dark", dark = true) { stepsPairResult("cli", plan = pinnedPlan) }

    @Test
    fun pair_integration_pinned_light() = capture("pair_integration_pinned_light", dark = false) { stepsPairResult("integration", plan = pinnedPlan) }

    @Test
    fun pair_integration_pinned_dark() = capture("pair_integration_pinned_dark", dark = true) { stepsPairResult("integration", plan = pinnedPlan) }

    @Test
    fun pair_collector_no_address_light() = capture("pair_collector_no_address_light", dark = false) { stepsPairResult("collector", plan = refusedPlan) }

    @Test
    fun pair_collector_no_address_dark() = capture("pair_collector_no_address_dark", dark = true) { stepsPairResult("collector", plan = refusedPlan) }

    @Test
    fun pair_collector_result_light() = capture("pair_collector_result_light", dark = false) { stepsPairResult("collector") }

    @Test
    fun pair_cli_result_dark() = capture("pair_cli_result_dark", dark = true) { stepsPairResult("cli") }

    @Test
    fun pair_portal_result_light() = capture("pair_portal_result_light", dark = false) { stepsPairResult("portal") }

    @Test
    fun pair_browser_result_light() = capture("pair_browser_result_light", dark = false) { stepsPairResult("browser", untrustedCertificate) }

    @Test
    fun pair_browser_result_dark() = capture("pair_browser_result_dark", dark = true) { stepsPairResult("browser", untrustedCertificate) }

    /** Full-bleed app-background surface for the pair sheet contents. */
    @Composable
    private fun ThemedSurface(content: @Composable () -> Unit) {
        androidx.compose.foundation.layout.Box(
            Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary),
        ) { content() }
    }
}
