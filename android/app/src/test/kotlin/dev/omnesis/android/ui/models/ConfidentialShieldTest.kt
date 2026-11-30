// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.longClick
import androidx.test.core.app.ApplicationProvider
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.ui.common.Loadable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The confidential shield through the real screens: it follows only confidential
 * names, says what it means to a screen reader, explains itself on tap and long
 * press, and never triggers the row it sits in.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ConfidentialShieldTest {
    @get:Rule val compose = createComposeRule()

    private val explanation: String =
        ApplicationProvider.getApplicationContext<android.content.Context>().getString(R.string.confidential_inference_explanation)

    @Test fun the_explanation_is_the_agreed_sentence() {
        assertEquals(
            "Confidential inference: requests are encrypted to a hardware enclave that the gateway verifies " +
                "before sending anything, so the provider can't read your data.",
            explanation,
        )
    }

    @Test fun only_the_confidential_preset_carries_a_shield() {
        compose.setContent { OmnesisTheme(darkTheme = false) { AddBackendForm(presets = confidentialPresets()) } }
        compose.onAllNodesWithContentDescription(explanation).assertCountEquals(1)
    }

    @Test fun tapping_the_shield_explains_it_without_choosing_the_provider() {
        compose.setContent { OmnesisTheme(darkTheme = false) { AddBackendForm(presets = confidentialPresets()) } }
        compose.onNodeWithContentDescription(explanation).performClick()
        compose.waitForIdle()
        compose.onAllNodesWithText(explanation).assertCountEquals(1)
        // The card's own action opens the form; the tap on the shield must not.
        compose.onAllNodesWithText("Configuring Tinfoil", substring = true).assertCountEquals(0)
    }

    @Test fun long_pressing_the_shield_explains_it_too() {
        compose.setContent { OmnesisTheme(darkTheme = false) { AddBackendForm(presets = confidentialPresets()) } }
        compose.onNodeWithContentDescription(explanation).performTouchInput { longClick() }
        compose.waitForIdle()
        compose.onAllNodesWithText(explanation).assertCountEquals(1)
        compose.onAllNodesWithText("Configuring Tinfoil", substring = true).assertCountEquals(0)
    }

    @Test fun tapping_a_backend_rows_shield_does_not_open_the_backend() {
        val opened = mutableListOf<String>()
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                BackendsContent(
                    Loadable.Content(confidentialBackendsOverview()),
                    onBack = {},
                    onRetry = {},
                    onOpenDetail = { opened += it },
                )
            }
        }
        compose.onAllNodesWithContentDescription(explanation, useUnmergedTree = true).assertCountEquals(1)
        // The fixture lists the confidential backend below the fold: scroll it into view first.
        compose.onNodeWithContentDescription(explanation, useUnmergedTree = true).performScrollTo().performClick()
        compose.mainClock.advanceTimeBy(500)
        compose.waitForIdle()
        assertTrue(opened.isEmpty())
        compose.onAllNodesWithText(explanation).assertCountEquals(1)
    }

    @Test fun the_models_screen_marks_the_confidential_assignment_only() {
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                ModelsContent(
                    Loadable.Content(confidentialModelsOverview()),
                    dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState.Connected("d1", "Gateway", listOf("admin")),
                    onBack = {},
                    onRetry = {},
                )
            }
        }
        compose.onAllNodesWithContentDescription(explanation).assertCountEquals(1)
    }

    @Test fun picker_choices_on_a_confidential_backend_are_marked() {
        val overview = confidentialModelsOverview()
        val tiles = ModelManagement.pickerBackends("agent", overview)
        assertTrue(tiles.single { it.providerId == "tinfoil" }.confidential)
        assertTrue(tiles.filter { it.providerId != "tinfoil" }.none { it.confidential })
        val options = ModelManagement.pickerOptions("agent", overview)
        assertTrue(options.single { it.id == "tinfoil/deepseek-v4-1-flash" }.confidential)
        assertTrue(options.filter { it.providerId != "tinfoil" }.none { it.confidential })
        val recent = confidentialRecentModels().map { ModelManagement.recentPickerOption("agent", it)!! }
        assertEquals(listOf(true, false), recent.map { it.confidential })
        assertTrue(DecisionSetup.isConfidential(DecisionSetup.Provider.Preset(tinfoilPreset())))
        assertTrue(!DecisionSetup.isConfidential(DecisionSetup.Provider.Custom))
    }
}
