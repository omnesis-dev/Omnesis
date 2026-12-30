// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.InferenceOverview
import dev.omnesis.android.transport.dto.ModelDisplay
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ResolvedAssignment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The switch that lets AI services outside the library's computer receive information. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp")
class OutsideServicesTest {
    @get:Rule val compose = createComposeRule()

    private val asked = mutableListOf<Boolean>()

    private fun overview(assignment: ResolvedAssignment, allowed: Boolean? = false, url: String = "https://api.example.com/v1", configured: Boolean = true) =
        ModelsOverview(
            assignmentDisplays = mapOf(
                "agent" to ModelDisplay(providerId = "example", providerLabel = "Example Provider", modelName = "m", available = true, configured = configured),
            ),
            inference = InferenceOverview(
                backends = mapOf("studio" to BackendStatus(type = "http", status = "ok", url = url)),
                assignments = mapOf("agent" to assignment),
                allowRemoteInference = allowed,
            ),
        )

    private val outside = ResolvedAssignment("http", backendKey = "studio")

    private fun show(overview: ModelsOverview, choice: OutsideServicesChoice = OutsideServicesChoice()) = compose.setContent {
        OmnesisTheme { OutsideServicesSection(overview, choice) { asked += it } }
    }

    @Test fun only_work_given_to_another_computer_counts() {
        assertTrue(overview(outside).usesOutsideServices)
        assertTrue(overview(ResolvedAssignment("codex")).usesOutsideServices)
        assertTrue("an unavailable service is still chosen", overview(outside.copy(available = false)).usesOutsideServices)
        assertFalse(overview(outside, url = "http://127.0.0.1:9000/v1").usesOutsideServices)
        assertFalse(overview(outside.copy(onHost = true)).usesOutsideServices)
        assertTrue("what the gateway says wins", overview(outside.copy(onHost = false), url = "http://127.0.0.1:9000").usesOutsideServices)
        assertFalse(overview(ResolvedAssignment("local")).usesOutsideServices)
        assertFalse(overview(outside, configured = false).usesOutsideServices)
    }

    @Test fun allowing_asks_first_and_cancel_changes_nothing() {
        show(overview(outside))
        compose.onNode(isToggleable()).assertIsOff().performClick()
        compose.onNodeWithText("Send information to AI services?").assertExists()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(emptyList<Boolean>(), asked)
        compose.onNode(isToggleable()).performClick()
        compose.onNodeWithText("Allow").performClick()
        assertEquals(listOf(true), asked)
    }

    @Test fun allowing_asks_nothing_when_no_service_is_chosen() {
        show(overview(ResolvedAssignment("local")))
        compose.onNode(isToggleable()).performClick()
        assertEquals(listOf(true), asked)
    }

    @Test fun stopping_asks_nothing() {
        show(overview(outside, allowed = true))
        compose.onNode(isToggleable()).assertIsOn().performClick()
        assertEquals(listOf(false), asked)
    }

    @Test fun a_gateway_that_does_not_report_the_setting_has_no_switch() {
        show(overview(outside, allowed = null))
        compose.onNode(isToggleable()).assertDoesNotExist()
        compose.onNodeWithText("External AI services").assertDoesNotExist()
    }

    @Test fun a_change_is_made_once_at_a_time() {
        show(overview(outside, allowed = true), OutsideServicesChoice(saving = true))
        compose.onNode(isToggleable()).assertIsNotEnabled()
    }

    @Test fun a_refused_change_says_so() {
        show(overview(outside), OutsideServicesChoice(failed = true))
        compose.onNodeWithText("Omnesis couldn’t save this choice. Try again.").assertExists()
    }
}
