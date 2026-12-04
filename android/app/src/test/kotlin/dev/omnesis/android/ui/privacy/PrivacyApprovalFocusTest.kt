// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.PrivacyApprovalDetail
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PrivacyApprovalFocusTest {
    @get:Rule val compose = createComposeRule()

    @Test fun aLongAnswerLandsWithBothDecisionControlsVisibleWithoutManualScrolling() {
        val state = mutableStateOf(PrivacyApprovalUiState())
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                PrivacyApprovalContent(state.value, onBack = {}, onRetry = {})
            }
        }
        compose.runOnIdle {
            state.value = PrivacyApprovalUiState(loading = false, detail = PrivacyApprovalDetail(
                id = "approval-example", status = "pending", question = "Prepare a project summary.",
                candidateAnswer = List(80) { "An invented project milestone with supporting details." }.joinToString("\n\n"),
            ))
        }
        compose.waitForIdle()
        compose.onNodeWithText("Share once").assertIsDisplayed()
        compose.onNodeWithText("Don't share").assertIsDisplayed()
    }
}
