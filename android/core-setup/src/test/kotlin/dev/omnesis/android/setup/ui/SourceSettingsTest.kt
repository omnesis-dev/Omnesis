// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.setup.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Text
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.junit4.createComposeRule
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.setup.SetupLedger
import dev.omnesis.android.setup.SetupStepCopy
import dev.omnesis.android.transport.SyncPassProgress
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h1600dp-xhdpi")
class SourceSettingsTest {
    @get:Rule val compose = createComposeRule()
    private var disabled = 0
    private var enabled = 0
    private var synced = 0

    private fun show(isOn: Boolean = true, syncing: Boolean = false, pass: SyncPassProgress? = null) {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                SourceSettings(
                    title = "Example source", enabled = isOn, syncing = syncing, pass = pass,
                    onEnable = { enabled++ }, onDisable = { disabled++ }, onSync = { synced++ },
                    copy = SetupStepCopy(
                        name = "Example source", glyph = Icons.Outlined.Refresh, tint = Color.Blue,
                        row = "Example records", value = "Example records", permissionLabel = "access",
                        onBody = "Enabled", ledger = SetupLedger(sent = listOf("Record dates"), staysLabel = "Stays on this phone", stays = listOf("Original files")),
                    ),
                    howItWorks = "Works on this phone.", status = { Text("Up to date") }, controls = {},
                )
            }
        }
    }

    @Test fun manageShowsStaticDisclosuresAndReturnsToSummary() {
        show()
        compose.onNodeWithText("What's sent").assertDoesNotExist()
        compose.onNodeWithContentDescription("Manage Example source").performClick()
        compose.onNodeWithText("What's sent").assertIsDisplayed()
        compose.onNodeWithText("Record dates").assertIsDisplayed()
        compose.onNodeWithText("How it works").assertIsDisplayed()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithContentDescription("Manage Example source").assertIsDisplayed()
    }

    @Test fun disableRequiresConfirmationAndCancelKeepsItEnabled() {
        show()
        compose.onNodeWithContentDescription("Manage Example source").performClick()
        compose.onNode(isToggleable()).performClick()
        compose.onNodeWithText("Cancel").performClick()
        compose.runOnIdle { assertEquals(0, disabled) }
        compose.onNode(isToggleable()).performClick()
        compose.onNodeWithText("Stop", useUnmergedTree = true).performClick()
        compose.runOnIdle { assertEquals(1, disabled) }
    }

    @Test fun enablingUsesExistingSetupAction() {
        show(isOn = false)
        compose.onNodeWithContentDescription("Sync Example source").assertDoesNotExist()
        compose.onNodeWithContentDescription("Manage Example source").performClick()
        compose.onNode(isToggleable()).performClick()
        compose.runOnIdle { assertEquals(1, enabled) }
    }

    @Test fun refreshUsesExistingActionAndIsDisabledWhileSyncing() {
        show()
        compose.onNodeWithContentDescription("Sync Example source").performClick()
        compose.runOnIdle { assertEquals(1, synced) }
        compose.onNodeWithText("What's sent").assertDoesNotExist()
        compose.onNodeWithContentDescription("Manage Example source").assertIsDisplayed()
    }

    @Test fun syncingPreventsDuplicateRefresh() {
        show(syncing = true)
        compose.onNodeWithContentDescription("Sync Example source").assertIsNotEnabled()
    }

    @Test fun backgroundPassShowsItsCountsAndPreventsDuplicateRefresh() {
        show(pass = SyncPassProgress("reading", "Reading records", processed = 12, total = 30))
        compose.onNodeWithText("Reading records").assertIsDisplayed()
        compose.onNodeWithText("12 of 30").assertIsDisplayed()
        compose.onNodeWithContentDescription("Sync Example source").assertIsNotEnabled()
    }

}
