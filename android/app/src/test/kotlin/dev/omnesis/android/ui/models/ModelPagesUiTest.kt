// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.CodexLoginFlow
import dev.omnesis.android.transport.dto.ModelBehaviorSettings
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.Loadable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What the pages behind Settings, Models let the owner do, and what they say about how it went. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h2400dp-xxhdpi")
class ModelPagesUiTest {
    @get:Rule val compose = createComposeRule()

    private val connected = ConnectionState.Connected("d1", "Studio Northstar", listOf("read", "admin"))

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) = compose.setContent { OmnesisTheme { content() } }

    // A chosen model whose backend was removed

    @Test fun every_job_whose_backend_is_gone_needs_attention_and_keeps_opening() {
        val roles = sampleModelsOverview().capabilities.map { it.role }.toTypedArray()
        show {
            ModelsContent(Loadable.Content(sampleModelsOverview().withRemovedBackend(*roles)), connected, onBack = {}, onRetry = {})
        }
        compose.onAllNodesWithText(REMOVED_BACKEND_WORDS, substring = true).assertCountEquals(roles.size)
        compose.onAllNodesWithText("Not configured", substring = true).assertCountEquals(0)
    }

    @Test fun an_older_gateway_s_own_sentence_is_shown_as_it_came() {
        val overview = sampleModelsOverview().withRemovedBackend("ocr", reasonCode = null)
        show { ModelsContent(Loadable.Content(overview), connected, onBack = {}, onRetry = {}) }
        compose.onAllNodesWithText(REMOVED_BACKEND_REASON, substring = true).assertCountEquals(1)
    }

    @Test fun every_reason_the_gateway_names_has_words() {
        for (code in listOf("service_removed", "api_key_missing", "model_not_downloaded", "remote_inference_disabled")) {
            assertTrue(code, modelReasonRes(code) != null)
        }
        assertEquals(null, modelReasonRes("something_newer"))
        assertEquals(null, modelReasonRes(null))
    }

    @Test fun the_picker_names_the_choice_that_is_gone_and_can_clear_it() {
        var cleared = 0
        val overview = sampleModelsOverview().withRemovedBackend("ocr")
        show {
            ModelPickerContent(
                cap = overview.capabilities.first { it.role == "ocr" },
                overview = overview,
                currentlyConfigured = ModelManagement.isConfigured(overview.inference.assignments["ocr"]),
                onClear = { cleared++ },
            )
        }
        compose.onNodeWithText("studio/small").assertExists()
        compose.onNodeWithText("Unavailable").assertExists()
        compose.onNodeWithText(REMOVED_BACKEND_WORDS).assertExists()
        compose.onNodeWithText("Clear assignment").performScrollTo().performClick()
        assertEquals(1, cleared)
    }

    @Test fun the_decision_page_names_the_choice_that_is_gone_and_offers_another() {
        val overview = sampleDecisionOverview().withRemovedBackend("decision")
        show { DecisionSetupContent(overview.capabilities.first { it.role == "decision" }, overview, DecisionUiState()) }
        compose.onNodeWithText("studio/small").assertExists()
        compose.onNodeWithText("Unavailable").assertExists()
        compose.onNodeWithText(REMOVED_BACKEND_WORDS).assertExists()
        compose.onNodeWithText("Clear assignment").assertExists()
        compose.onNodeWithText("Change provider").performClick()
        compose.onNodeWithText("Choose a provider").assertExists()
    }

    // The backends

    @Test fun every_kind_of_backend_opens_its_own_page() {
        val opened = mutableListOf<String>()
        show {
            BackendsContent(
                Loadable.Content(sampleBackendsOverview()),
                credentials = sampleCredentials(),
                onBack = {},
                onRetry = {},
                onOpenDetail = { opened += it },
                onOpenCodex = { opened += "codex page" },
                onOpenProviderKey = { opened += "key $it" },
            )
        }
        compose.onNodeWithText("Codex").performClick()
        compose.onNodeWithText("northstar").performClick()
        compose.onNodeWithText("Example Provider").performClick()
        assertEquals(listOf("codex page", "northstar", "key example-provider"), opened)
    }

    @Test fun a_backend_is_tested_on_its_page_and_answers_there() {
        var probe by mutableStateOf<BackendsViewModel.ProbeState?>(null)
        var tests = 0
        show { BackendDetailContent("deepseek", sampleBackendDetailRow(), probe, onTest = { tests++ }) }
        compose.onNodeWithText("Test connection").performClick()
        assertEquals(1, tests)
        compose.runOnIdle { probe = BackendsViewModel.ProbeState.Ok(2) }
        compose.onNodeWithText("Connected: 2 models").assertExists()
        compose.runOnIdle { probe = BackendsViewModel.ProbeState.Fail("connection refused") }
        compose.onNodeWithText("connection refused").assertExists()
    }

    @Test fun removing_a_backend_asks_first() {
        var removed = 0
        show { BackendDetailContent("deepseek", sampleBackendDetailRow(), onRemove = { removed++ }) }
        compose.onNodeWithText("Remove backend").performScrollTo().performClick()
        assertEquals(0, removed)
        compose.onNodeWithText("Remove this backend?").assertExists()
        compose.onNodeWithText("Remove").performClick()
        assertEquals(1, removed)
    }

    @Test fun the_page_leaves_only_once_the_backend_is_gone() {
        var gone by mutableStateOf(false)
        var notice by mutableStateOf<BackendsViewModel.Notice?>(null)
        var left = 0
        lateinit var remove: () -> Unit
        show { LeaveOnceRemoved(gone, notice, { left++ }) { remove = it } }
        compose.runOnIdle { remove() }
        compose.runOnIdle { notice = BackendsViewModel.Notice(ok = false, text = "Couldn't remove it.") }
        compose.runOnIdle { gone = true }
        compose.runOnIdle { assertEquals("a failed removal does not leave the page later", 0, left) }
        compose.runOnIdle {
            gone = false
            notice = null
        }
        compose.runOnIdle { remove() }
        compose.runOnIdle { gone = true }
        compose.runOnIdle { assertEquals(1, left) }
    }

    @Test fun a_check_that_answered_is_asked_anew_the_next_time() {
        val target = ModelManagement.verifyTargets(sampleBackendDetailRow()).first()
        var verifies by mutableStateOf(emptyMap<String, BackendsViewModel.VerifyState>())
        val asked = mutableListOf<String>()
        show {
            BackendDetailContent(
                "deepseek",
                sampleBackendDetailRow(),
                verifies = verifies,
                onVerify = { asked += "first" },
                onReVerify = { asked += "again" },
            )
        }
        val row = compose.onNodeWithTag("backend-check-${target.id}").performScrollTo()
        row.performClick()
        compose.runOnIdle { verifies = mapOf(target.id to BackendsViewModel.VerifyState.Verdict(supported = true, detail = "")) }
        compose.onNodeWithText("It works.").assertExists()
        row.performClick()
        assertEquals(listOf("first", "again"), asked)
    }

    @Test fun codex_signs_in_with_a_code_that_can_be_checked_or_given_up() {
        var flow by mutableStateOf<CodexLoginFlow?>(null)
        val asked = mutableListOf<String>()
        show {
            CodexContent(
                CodexBackendStatus(),
                flow = flow,
                onStartLogin = { asked += "login" },
                onCheckLogin = { asked += "check" },
                onCancelLogin = { asked += "cancel" },
            )
        }
        compose.onNodeWithText("Remove Codex").assertDoesNotExist()
        compose.onNodeWithText("Log in to OpenAI").performClick()
        compose.runOnIdle { flow = CodexLoginFlow("f", "pending", "https://auth.example.com/device", "KXTP-4M9Q") }
        compose.onNodeWithText("KXTP-4M9Q").assertExists()
        compose.onNodeWithText("Check login").performClick()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(listOf("login", "check", "cancel"), asked)
    }

    @Test fun removing_codex_asks_first() {
        var removed = 0
        show { CodexContent(sampleBackendsOverview().inference.codex, onRemove = { removed++ }) }
        compose.onNodeWithText("Remove Codex").performScrollTo().performClick()
        assertEquals(0, removed)
        compose.onNodeWithText("Remove").performClick()
        assertEquals(1, removed)
    }

    @Test fun a_stored_key_can_be_cleared_and_its_models_read_again() {
        val asked = mutableListOf<String>()
        show { ProviderKeyContent(sampleCredentials()[0], onRefreshModels = { asked += "refresh" }, onClear = { asked += "clear" }) }
        compose.onNodeWithText("Refresh model list").performClick()
        compose.onNodeWithText("Clear key").performClick()
        assertEquals(listOf("refresh"), asked)
        compose.onNodeWithText("Clear this key?").assertExists()
        compose.onNodeWithText("Replace key").assertExists()
    }

    @Test fun a_key_the_provider_would_refuse_cannot_be_saved() {
        val saved = mutableListOf<Map<String, String>>()
        show { SetCredentialForm(sampleCredentials()[0], onSave = { saved += it }) }
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextInput("wrong")
        compose.onNodeWithText("Save").assertIsNotEnabled()
    }

    // The picker

    @Test fun the_picker_says_how_the_last_change_went() {
        val overview = sampleModelsOverview()
        show {
            ModelPickerContent(
                overview.capabilities.first { it.role == "agent" },
                overview,
                currentlyConfigured = true,
                notice = ModelsViewModel.Notice(ok = false, text = "Couldn't assign the model."),
            )
        }
        compose.onNodeWithText("Couldn't assign the model.").assertExists()
    }

    @Test fun the_model_in_use_is_the_one_picked_in_its_providers_list() {
        val base = sampleModelsOverview()
        val overview = base.copy(modelSettings = mapOf("ocr" to ModelBehaviorSettings("northstar/dots-ocr")))
        show {
            ModelPickerContent(overview.capabilities.first { it.role == "ocr" }, overview, currentlyConfigured = true, previewSelectedBackend = "northstar")
        }
        compose.onNodeWithTag("model-option-northstar/dots-ocr").assertIsSelected()
        compose.onNodeWithTag("model-option-northstar/llama-vision-8b").assertIsNotSelected()
    }

    @Test fun a_model_id_can_be_typed_by_hand() {
        val overview = sampleModelsOverview()
        val picked = mutableListOf<String>()
        show {
            ModelPickerContent(
                overview.capabilities.first { it.role == "agent" },
                overview,
                currentlyConfigured = true,
                previewSelectedBackend = "northstar",
                onPick = { picked += it.id },
            )
        }
        compose.onNodeWithText("Use this model").assertIsNotEnabled()
        compose.onNodeWithText("model-id").performTextInput("reasoner-v3")
        compose.onNodeWithText("Use this model").assertIsEnabled().performClick()
        assertEquals(listOf("northstar/reasoner-v3"), picked)
    }

    @Test fun removing_a_model_from_the_gateway_asks_first() {
        val overview = sampleModelsOverview()
        val installed = ModelManagement.localModelRows("embedder", overview, null)
            .first { it.state == ModelManagement.LocalModelState.Installed }.entry
        val removed = mutableListOf<String>()
        show {
            ModelPickerContent(
                overview.capabilities.first { it.role == "embedder" },
                overview,
                currentlyConfigured = true,
                previewSelectedBackend = "local",
                onUninstall = { removed += it },
            )
        }
        compose.onNodeWithContentDescription("Remove ${installed.name}").performClick()
        assertTrue(removed.isEmpty())
        compose.onNodeWithText("Remove ${installed.name}?").assertExists()
        compose.onNodeWithText("Remove").performClick()
        assertEquals(listOf(installed.id), removed)
    }
}
