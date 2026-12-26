// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.ui.test.assertIsDisplayed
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** An image search model on another machine receives the small copies, so it is asked about first. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h1600dp")
class RemoteImageModelTest {
    @get:Rule val compose = createComposeRule()

    private val capability = CapabilityMeta(
        role = IMAGE_EMBEDDER_ROLE, title = "Image search", description = "Finds photos and picture attachments by what they show.",
        icon = "image", section = "core",
    )

    private fun backend(url: String?) = BackendStatus(
        type = "http", status = "ok", url = url, models = listOf("embed-3"), modelRoles = mapOf("embed-3" to listOf(IMAGE_EMBEDDER_ROLE)),
    )

    private val overview = ModelsOverview(
        capabilities = listOf(capability),
        inference = InferenceOverview(
            backends = mapOf(
                "northstar" to backend("https://api.northstar.example/v1"),
                "here" to backend("http://127.0.0.1:9000/v1"),
                "unnamed" to backend(null),
            ),
        ),
    )

    private fun option(value: String) =
        ModelManagement.PickerOption(id = value, providerId = value.substringBefore('/'), label = value, detail = "", apply = ModelManagement.Apply.Assign(value))

    private val picked = mutableListOf<String>()

    private fun show(backend: String) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            ModelPickerContent(
                cap = capability, overview = overview, currentlyConfigured = false, previewSelectedBackend = backend,
                onPick = { picked += it.id },
            )
        }
    }

    @Test
    fun the_recipient_is_the_host_the_copies_would_go_to() {
        assertEquals("api.northstar.example", imageCopiesRecipient(option("northstar/embed-3"), overview))
        assertNull(imageCopiesRecipient(option("here/embed-3"), overview))
        assertEquals("unnamed", imageCopiesRecipient(option("unnamed/embed-3"), overview))
        assertEquals("missing", imageCopiesRecipient(option("missing/embed-3"), overview))
    }

    @Test
    fun a_model_elsewhere_is_assigned_only_after_a_yes() {
        show("northstar")
        compose.onNodeWithTag("model-option-northstar/embed-3").performScrollTo().performClick()
        compose.onNodeWithText("Send small copies of your pictures to api.northstar.example?").assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertTrue(picked.isEmpty())

        compose.onNodeWithTag("model-option-northstar/embed-3").performScrollTo().performClick()
        compose.onNodeWithText("Send copies and use").performClick()
        compose.waitForIdle()
        assertEquals(listOf("northstar/embed-3"), picked)
    }

    @Test
    fun a_model_on_the_gateways_own_machine_is_assigned_at_once() {
        show("here")
        compose.onNodeWithTag("model-option-here/embed-3").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(listOf("here/embed-3"), picked)
    }
}
