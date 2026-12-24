// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w411dp-h891dp-xxhdpi")
class HomeNoticesTest {
    @get:Rule
    val compose = createComposeRule()

    private fun notice(text: String) = HomeNotice(text) { Text(text) }
    private var notices by mutableStateOf(listOf(notice("Access request"), notice("Pairing request"), notice("Permissions")))

    private fun show() = compose.setContent {
        OmnesisTheme(darkTheme = true) {
            Column {
                HomeNotices(notices)
                Text("The screen")
            }
        }
    }

    @Test fun `only the most urgent notice shows until the rest are asked for`() {
        show()
        compose.onNodeWithText("Access request").assertIsDisplayed()
        compose.onNodeWithText("Pairing request").assertDoesNotExist()
        compose.onNodeWithText("2 more notices").performClick()
        compose.onNodeWithText("Pairing request").assertIsDisplayed()
        compose.onNodeWithText("Permissions").assertIsDisplayed()
        compose.onNodeWithText("Show less").performClick()
        compose.onNodeWithText("Pairing request").assertDoesNotExist()
    }

    @Test fun `the screen starts below the notices`() {
        show()
        val more = compose.onNodeWithTag("home.moreNotices").getUnclippedBoundsInRoot()
        assertTrue(compose.onNodeWithText("The screen").getUnclippedBoundsInRoot().top >= more.bottom)
    }

    @Test fun `one notice has nothing to fold and none takes no room`() {
        notices = notices.take(1)
        show()
        compose.onNodeWithTag("home.moreNotices").assertDoesNotExist()
        notices = emptyList()
        compose.waitForIdle()
        assertTrue(compose.onNodeWithText("The screen").getUnclippedBoundsInRoot().top.value == 0f)
    }
}
