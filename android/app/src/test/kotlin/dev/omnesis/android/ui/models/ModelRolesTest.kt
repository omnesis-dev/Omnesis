// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.material3.Text
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.CapabilityMeta
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The two picture models are named in the app's language; every other one keeps the gateway's words. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "de-w411dp-h1600dp")
class ModelRolesTest {
    @get:Rule val compose = createComposeRule()

    private fun show(role: String) = compose.setContent {
        val cap = CapabilityMeta(role, title = "Title of $role", description = "Description of $role")
        Text(modelRoleTitle(cap))
        Text(modelRoleDescription(cap))
    }

    @Test fun a_picture_model_is_said_in_the_apps_language() {
        show(IMAGE_CAPTIONER_ROLE)
        compose.onNodeWithText("Bildbeschreibungen").assertExists()
        compose.onNodeWithText("Schreibt zu jedem Foto", substring = true).assertExists()
        compose.onNodeWithText("Description of", substring = true).assertDoesNotExist()
    }

    @Test fun every_other_model_keeps_the_gateways_words() {
        show("agent")
        compose.onNodeWithText("Title of agent").assertExists()
        compose.onNodeWithText("Description of agent").assertExists()
    }
}
