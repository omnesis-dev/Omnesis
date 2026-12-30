// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.SearchScoreBreakdown
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Why a result ranks where it does. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SearchScoreChipsTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun a_date_and_a_picture_say_how_they_counted() {
        compose.setContent { OmnesisTheme { ScoreBreakdownStrip(SearchScoreBreakdown(temporalRank = 2, imageStrength = 0.418)) } }
        compose.onNodeWithText("time", substring = true).assertExists()
        compose.onNodeWithText("#2", substring = true).assertExists()
        compose.onNodeWithText("match strength", substring = true).assertExists()
        compose.onNodeWithText("0.42", substring = true).assertExists()
    }

    @Test
    fun a_result_found_without_them_does_not_mention_them() {
        compose.setContent { OmnesisTheme { ScoreBreakdownStrip(SearchScoreBreakdown(bm25Rank = 1)) } }
        compose.onNodeWithText("time", substring = true).assertDoesNotExist()
        compose.onNodeWithText("match strength", substring = true).assertDoesNotExist()
    }
}
