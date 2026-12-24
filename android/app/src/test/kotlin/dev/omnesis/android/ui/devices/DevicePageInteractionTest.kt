// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.ui.common.Loadable
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A device's row opens its page, and what can be done with the device is done there. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class DevicePageInteractionTest {
    @get:Rule val compose = createComposeRule()

    private val now = 1_800_000_000_000L
    private val studio = DeviceRecord(id = "studio", name = "Studio Desktop", kind = "collector", pairedAt = now - 60_000, online = false, lastSeenAt = now)
    private val token = TokenRecord(id = "token", deviceId = "studio", name = "initial", scopes = listOf("read"), createdAt = now - 60_000)
    private val tokens = mutableStateOf<Map<String, Loadable<List<TokenRecord>>>>(emptyMap())
    private val asked = mutableListOf<String>()

    private fun open(devices: List<DeviceRecord> = listOf(studio), focused: String? = null, notice: DevicesViewModel.Notice? = null) {
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme {
                    DevicesContent(
                        devices = Loadable.Content(devices),
                        thisDeviceId = "phone",
                        tokens = tokens.value,
                        notice = notice,
                        careActions = DeviceCareActions(onRevoke = { device, _ -> asked += "revoke ${device.id}" }),
                        onBack = { asked += "back" },
                        onRetry = {},
                        onLoadTokens = { asked += "tokens $it" },
                        onRevokeToken = { id, device -> asked += "revoke $id of $device" },
                        onRepairDevice = { asked += "repair ${it.id}" },
                        focusedDeviceId = focused,
                        now = now,
                    )
                }
            }
        }
    }

    @Test fun `a row opens the device's page, and back returns to the list`() {
        open()
        compose.onNodeWithTag("devices.row.studio").performClick()
        compose.onNodeWithText("Repair device…").performClick()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithTag("devices.row.studio").assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.runOnIdle { assertEquals(listOf("repair studio", "back"), asked) }
    }

    @Test fun `tokens are read once Advanced opens, and one is revoked only after it is confirmed`() {
        open(focused = "studio")
        compose.runOnIdle { assertEquals(emptyList<String>(), asked) }
        compose.onNodeWithText("Advanced").performScrollTo().performClick()
        compose.onNodeWithText("Loading tokens…").assertExists()
        compose.runOnIdle { tokens.value = mapOf("studio" to Loadable.Content(listOf(token))) }
        compose.onNodeWithText("Revoke").performScrollTo().performClick()
        compose.onNodeWithText("Anything still using it will stop working.").assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf("tokens studio"), asked) }
        compose.onNode(androidx.compose.ui.test.hasText("Revoke") and androidx.compose.ui.test.hasAnyAncestor(androidx.compose.ui.test.isDialog())).performClick()
        compose.runOnIdle { assertEquals(listOf("tokens studio", "revoke token of studio"), asked) }
    }

    @Test fun `revoking a device is confirmed first`() {
        open(focused = "studio")
        compose.onNodeWithText("Revoke device…").performScrollTo().performClick()
        compose.onNodeWithText("Revoke device \"Studio Desktop\"?").assertIsDisplayed()
        compose.onNodeWithText("Revoke").performClick()
        compose.runOnIdle { assertEquals(listOf("revoke studio"), asked) }
    }

    @Test fun `the phone in use cannot be repaired, and its page says why`() {
        open(listOf(studio.copy(id = "phone", name = "Test phone", kind = "android")), focused = "phone")
        compose.onNodeWithText("Repair device…").assertIsNotEnabled()
        compose.onNodeWithText("You can't repair the phone you are using.").assertExists()
    }

    @Test fun `how an action on one device ended is said on its page and not over the list`() {
        open(notice = DevicesViewModel.Notice(false, "Studio Desktop could not be revoked.", "studio"))
        compose.onNodeWithText("Studio Desktop could not be revoked.").assertDoesNotExist()
        compose.onNodeWithTag("devices.row.studio").performClick()
        compose.onNodeWithText("Studio Desktop could not be revoked.").assertIsDisplayed()
    }
}
