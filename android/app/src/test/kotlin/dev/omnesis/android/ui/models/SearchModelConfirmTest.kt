// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.InferenceOverview
import dev.omnesis.android.transport.dto.ModelsOverview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Another search model means that the whole library is prepared again, so it is asked about first. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h1600dp")
class SearchModelConfirmTest {
    @get:Rule val compose = createComposeRule()

    private val picked = mutableListOf<String>()

    private fun show(role: String) {
        val capability = CapabilityMeta(role = role, title = "Example", description = "An example.", icon = "search", section = "core")
        val backend = BackendStatus(
            type = "http", status = "ok", url = "http://127.0.0.1:9000/v1", models = listOf("embed-3"), modelRoles = mapOf("embed-3" to listOf(role)),
        )
        val overview = ModelsOverview(capabilities = listOf(capability), inference = InferenceOverview(backends = mapOf("here" to backend)))
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                ModelPickerContent(cap = capability, overview = overview, currentlyConfigured = true, previewSelectedBackend = "here", onPick = { picked += it.id })
            }
        }
    }

    private fun pick() = compose.onNodeWithTag("model-option-here/embed-3").performScrollTo().performClick()

    @Test
    fun another_search_model_is_used_only_after_a_yes() {
        show(EMBEDDER_ROLE)
        pick()
        compose.onNodeWithText("Omnesis prepares everything in your library for this model", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertTrue(picked.isEmpty())

        pick()
        compose.onNode(hasText("Use this model") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        assertEquals(listOf("here/embed-3"), picked)
    }

    @Test
    fun a_model_for_something_else_is_used_at_once() {
        show("agent")
        pick()
        compose.waitForIdle()
        assertEquals(listOf("here/embed-3"), picked)
    }
}
