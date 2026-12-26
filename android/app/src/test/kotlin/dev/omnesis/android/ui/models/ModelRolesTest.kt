// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.material3.Text
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.ModelsOverview
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the gateway says of a model's use, which it says in English, in the app's language. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "de-w411dp-h1600dp")
class ModelRolesTest {
    @get:Rule val compose = createComposeRule()

    private fun cap(role: String, experimental: Boolean = false) =
        CapabilityMeta(role, title = "Title of $role", description = "Description of $role", experimental = experimental)

    private fun show(cap: CapabilityMeta, overview: ModelsOverview = ModelsOverview(capabilities = listOf(cap))) = compose.setContent {
        Text(modelRoleTitle(cap.role, cap.title))
        Text(modelRoleDescription(cap, overview))
    }

    @Test fun a_role_the_app_knows_is_said_in_its_language() {
        show(cap(IMAGE_CAPTIONER_ROLE))
        compose.onNodeWithText("Bildbeschreibungen").assertExists()
        compose.onNodeWithText("Schreibt zu jedem Foto", substring = true).assertExists()
        compose.onNodeWithText("Description of", substring = true).assertDoesNotExist()
    }

    @Test fun a_role_from_a_newer_gateway_keeps_the_gateways_words() {
        show(cap("future-role"))
        compose.onNodeWithText("Title of future-role").assertExists()
        compose.onNodeWithText("Description of future-role").assertExists()
    }

    @Test fun a_role_named_by_its_id_alone_still_has_a_name() {
        compose.setContent { Text(modelRoleTitle("future-role")) }
        compose.onNodeWithText("future-role").assertExists()
    }

    @Test fun the_decision_model_does_more_on_an_experimental_gateway() {
        val decision = cap(DecisionSetup.ROLE)
        show(decision, ModelsOverview(capabilities = listOf(decision, cap("watch-judge", experimental = true))))
        compose.onNodeWithText("Im experimentellen Modus", substring = true).assertExists()
    }

    @Test fun and_not_on_an_ordinary_one() {
        show(cap(DecisionSetup.ROLE))
        compose.onNodeWithText("Trifft kleine Entscheidungen", substring = true).assertExists()
        compose.onNodeWithText("Im experimentellen Modus", substring = true).assertDoesNotExist()
    }
}
