// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performScrollTo
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.ws.DeviceSocket
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.session.GatewayNotices
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.devices.DevicesContent
import dev.omnesis.android.ui.models.ModelsContent
import dev.omnesis.android.ui.models.sampleModelsOverview
import dev.omnesis.android.pairing.PairingTlsMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class SettingsNavigationTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun gatewaySectionOpensModelAndDeviceManagement() {
        var modelsOpened = 0
        var devicesOpened = 0
        var policiesOpened = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = SettingsViewModel.GatewayInfo(
                        name = "Studio Northstar",
                        url = "https://gateway.example.com:7600",
                        deviceId = "dev-example",
                        scopes = listOf("read", "admin"),
                    ),
                    connection = ConnectionState.Connected(
                        deviceId = "dev-example",
                        deviceName = "Studio Northstar",
                        scopes = listOf("read", "admin"),
                    ),
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { null },
                    onUnpair = {},
                    onOpenModels = { modelsOpened += 1 },
                    onOpenDevices = { devicesOpened += 1 },
                    onOpenPolicies = { policiesOpened += 1 },
                )
            }
        }

        compose.onNodeWithText("Models").assertIsDisplayed().performClick()
        compose.onNodeWithText("Devices").assertIsDisplayed().performClick()
        // The gateway's own policy documents, distinct from the published app-store policy
        // the About section links out to.
        compose.onNodeWithText("Policies").assertIsDisplayed().performClick()
        compose.runOnIdle {
            assertEquals(1, modelsOpened)
            assertEquals(1, devicesOpened)
            assertEquals(1, policiesOpened)
        }
    }

    @Test
    fun choosingALanguageShowsItOnTheRowAndClosesTheList() {
        compose.setContent {
            var language by remember { mutableStateOf<AppLanguageMode?>(AppLanguageMode.AUTO) }
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = null, connection = ConnectionState.Disconnected, mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(), onClose = {}, onSetAppearance = {}, onSaveUrl = { null }, onUnpair = {},
                    languageMode = language, onSetLanguage = { language = it },
                )
            }
        }
        compose.onNodeWithText("Language").performScrollTo().performClick()
        // A touch does not reach a sheet's own window here, so the row is asked directly.
        compose.onNodeWithText("Français").performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.onNodeWithText("Deutsch").assertDoesNotExist()
        compose.onNodeWithText("Français").assertExists()
    }

    private fun showGateway(accessOffered: Boolean, notices: GatewayNotices = GatewayNotices(), onCode: () -> Unit = {}, onUnpair: () -> Unit = {}) {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = recoveryGateway(PairingTlsMode.PINNED_LEAF),
                    connection = ConnectionState.Disconnected,
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { null },
                    onUnpair = onUnpair,
                    onOpenAccessHome = if (accessOffered) ({}) else null,
                    onOpenAccessAuthorization = onCode,
                    gatewayNotices = notices,
                )
            }
        }
    }

    @Test
    fun anAssistantsCodeIsEnteredFromSettingsOnlyWhereThereIsNoAccessPage() {
        var entered = 0
        showGateway(accessOffered = false, onCode = { entered += 1 })
        compose.onNodeWithText("Access").assertDoesNotExist()
        compose.onNodeWithText("Enter an assistant’s code").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(1, entered) }
    }

    @Test
    fun theAccessPageStandsInForTheCode() {
        showGateway(accessOffered = true)
        compose.onNodeWithText("Access").assertExists()
        compose.onNodeWithText("Enter an assistant’s code").assertDoesNotExist()
    }

    @Test
    fun aGatewayThatStoppedSyncingSaysSoOnTheWayToItsStorage() {
        showGateway(accessOffered = true, notices = GatewayNotices(GatewayNotices.Storage.BLOCKED, update = "1.5.0"))
        compose.onNodeWithText("Storage: Full, sync is paused", useUnmergedTree = true).assertExists()
    }

    @Test
    fun unpairingAsksFirst() {
        var unpaired = 0
        showGateway(accessOffered = true, onUnpair = { unpaired += 1 })
        compose.onNodeWithText("Unpair").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(0, unpaired) }
        compose.onNodeWithText("Your data stays on the gateway.", substring = true).assertExists()
        compose.onNodeWithText("Cancel").performClick()
        compose.runOnIdle { assertEquals(0, unpaired) }
    }

    @Test
    fun aboutSectionOpensThePublishedMobilePrivacyPolicy() {
        var opened = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = null,
                    connection = ConnectionState.Disconnected,
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { null },
                    onUnpair = {},
                    onOpenPrivacyPolicy = { opened += 1 },
                )
            }
        }

        compose.onNodeWithText("Privacy policy").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(1, opened) }
        assertEquals("https", android.net.Uri.parse(MOBILE_PRIVACY_POLICY_URL).scheme)
    }

    @Test
    fun gatewayUrlValidationErrorIsShownInsteadOfEscapingTheClickHandler() {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = SettingsViewModel.GatewayInfo(
                        name = "Public gateway",
                        url = "https://public-gateway.example.com",
                        deviceId = "dev-public",
                        scopes = listOf("read", "admin"),
                        tlsMode = PairingTlsMode.PINNED_LEAF,
                    ),
                    connection = ConnectionState.Disconnected,
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { "Re-pair to change this gateway authority" },
                    onUnpair = {},
                )
            }
        }

        compose.onNodeWithText("Edit").performClick()
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithText("Re-pair to change this gateway authority").assertIsDisplayed()
    }

    @Test
    fun successfulGatewayUrlSaveRecomposesWithTheNewUrl() {
        val original = "https://gateway.example.com:7600"
        val updated = "https://gateway.tailnet.example:7600"
        compose.setContent {
            var gateway by remember {
                mutableStateOf(
                    SettingsViewModel.GatewayInfo(
                        name = "Studio Northstar",
                        url = original,
                        deviceId = "dev-example",
                        scopes = listOf("read", "admin"),
                    ),
                )
            }
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = gateway,
                    connection = ConnectionState.Disconnected,
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { value -> gateway = gateway.copy(url = value); null },
                    onUnpair = {},
                )
            }
        }

        compose.onNodeWithText("Edit").performClick()
        compose.onNodeWithText(original).performTextReplacement(updated)
        compose.onNodeWithText("Save").performClick()
        compose.onNodeWithText(updated).assertIsDisplayed()
    }

    private fun recoveryGateway(tlsMode: PairingTlsMode) = SettingsViewModel.GatewayInfo(
        name = "Studio Northstar",
        url = "https://gateway.example.com:7600",
        deviceId = "dev-example",
        scopes = listOf("read", "admin"),
        tlsMode = tlsMode,
    )

    @Test
    fun systemTrustedAddressOffersChangeThatReachesRepairWithoutAnEditor() {
        var repairs = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = recoveryGateway(PairingTlsMode.SYSTEM),
                    connection = ConnectionState.Disconnected,
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { error("a system-trusted address is never saved from Settings") },
                    onUnpair = {},
                    onRepair = { repairs += 1 },
                )
            }
        }

        compose.onNodeWithText("Edit").assertDoesNotExist()
        compose.onNodeWithText("Change address").performClick()
        compose.onNodeWithText("Gateway address changed?").assertIsDisplayed()
        compose.onNodeWithText("Edit address").assertDoesNotExist()
        compose.onNodeWithText("Re-pair").performClick()
        // Re-pair from the recovery dialog starts at once: no second confirmation.
        compose.onNodeWithText("Re-pair with gateway?").assertDoesNotExist()
        compose.runOnIdle { assertEquals(1, repairs) }
    }

    @Test
    fun fixConnectionOnAPinnedPairingOffersTheAddressEditor() {
        var repairs = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = recoveryGateway(PairingTlsMode.PINNED_LEAF),
                    connection = ConnectionState.Failed(DeviceSocket.FailureKind.CERTIFICATE, "pin mismatch"),
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { null },
                    onUnpair = {},
                    onRepair = { repairs += 1 },
                )
            }
        }

        compose.onNodeWithText("Fix connection").performClick()
        compose.onNodeWithText("Edit address").performClick()
        compose.onNodeWithText("Gateway address changed?").assertDoesNotExist()
        compose.onNodeWithText("Save").assertIsDisplayed()
        compose.runOnIdle { assertEquals(0, repairs) }
    }

    @Test
    fun healthyConnectionOffersNoFix() {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = recoveryGateway(PairingTlsMode.SYSTEM),
                    connection = ConnectionState.Connected("dev-example", "Studio Northstar", listOf("read")),
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { null },
                    onUnpair = {},
                )
            }
        }

        compose.onNodeWithText("Fix connection").assertDoesNotExist()
    }

    @Test
    fun repairConfirmationStatesWhatThePhoneKeeps() {
        var repairs = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SettingsContent(
                    gateway = recoveryGateway(PairingTlsMode.SYSTEM),
                    connection = ConnectionState.Disconnected,
                    mode = AppearanceMode.SYSTEM,
                    appVersion = sampleAppVersion(),
                    onClose = {},
                    onSetAppearance = {},
                    onSaveUrl = { null },
                    onUnpair = {},
                    onRepair = { repairs += 1 },
                )
            }
        }

        compose.onNodeWithText("Re-pair with gateway").performScrollTo().performClick()
        compose.onNodeWithText(REPAIR_CONFIRM_BODY).assertIsDisplayed()
        compose.onNodeWithText("Re-pair").performClick()
        compose.runOnIdle { assertEquals(1, repairs) }
    }

    @Test
    fun modelsLeadingActionReturnsToSettings() {
        var backs = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                ModelsContent(
                    state = Loadable.Loading,
                    connection = ConnectionState.Disconnected,
                    onBack = { backs += 1 },
                    onRetry = {},
                )
            }
        }

        compose.onNodeWithContentDescription("Back").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, backs) }
    }

    @Test
    fun modelsBackendActionOpensBackendManagement() {
        var backendsOpened = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                ModelsContent(
                    state = Loadable.Content(sampleModelsOverview()),
                    connection = ConnectionState.Disconnected,
                    onBack = {},
                    onRetry = {},
                    onOpenBackends = { backendsOpened += 1 },
                )
            }
        }

        compose.onNodeWithText("Backends").performScrollTo().assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, backendsOpened) }
    }

    @Test
    fun devicesLeadingActionReturnsToSettings() {
        var backs = 0
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                DevicesContent(
                    devices = Loadable.Loading,
                    tokens = emptyMap(),
                    onBack = { backs += 1 },
                    onRetry = {},
                )
            }
        }

        compose.onNodeWithContentDescription("Back").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, backs) }
    }
}
