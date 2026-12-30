// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.AgentProviderFailureDetail
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What a failed answer says, and where it sends the owner to put it right. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AnswerFailureTest {
    @get:Rule val compose = createComposeRule()

    private fun explained(code: String?, status: Int? = null, providerCode: String? = null, message: String = "") =
        answerFailure(AgentTurnFailure(message, code, AgentProviderFailureDetail(status = status, code = providerCode)))

    @Test
    fun what_the_owner_can_put_right_comes_with_the_way_there() {
        val model = AnswerFailure.Remedy.MODEL
        val service = AnswerFailure.Remedy.SERVICE
        assertEquals(AnswerFailure(R.string.agent_failure_model_unusable, model), explained("model_unavailable"))
        assertEquals(AnswerFailure(R.string.agent_failure_model_gone, model), explained("http_api_error", 404))
        assertEquals(AnswerFailure(R.string.agent_failure_key_refused, service), explained("http_api_error", 401))
        assertEquals(AnswerFailure(R.string.agent_failure_key_refused, service), explained("codex_not_authenticated"))
        assertEquals(AnswerFailure(R.string.agent_failure_out_of_credit, service), explained("http_api_error", 402))
    }

    @Test
    fun what_passes_by_itself_offers_no_page_to_open() {
        assertEquals(AnswerFailure(R.string.agent_failure_busy), explained("http_api_error", 429))
        assertEquals(AnswerFailure(R.string.agent_failure_usage_limit), explained("claude_code_usage_limited", 429))
        assertEquals(AnswerFailure(R.string.agent_failure_unreachable), explained("http_request_error"))
        assertEquals(AnswerFailure(R.string.agent_failure_cut_off), explained("output_truncated"))
        assertEquals(AnswerFailure(R.string.agent_failure_no_answer), explained("http_api_error", 500))
    }

    @Test
    fun a_used_up_account_is_told_from_too_many_requests() {
        assertEquals(R.string.agent_failure_out_of_credit, explained("http_api_error", 429, "insufficient_quota").message)
    }

    @Test
    fun an_answer_read_back_from_history_has_its_status_in_the_message() {
        assertEquals(R.string.agent_failure_model_gone, explained("http_api_error", message = "No such model (HTTP 404).").message)
    }

    @Test
    fun an_unknown_cause_still_says_something() {
        assertEquals(AnswerFailure(R.string.agent_failure_other), explained("a_future_code"))
        assertEquals(AnswerFailure(R.string.agent_failure_other), explained(null))
    }

    @Test
    fun the_card_opens_ai_settings_and_keeps_the_technical_reason_one_tap_away() {
        var opened = 0
        val failure = AgentTurnFailure("The provider refused the key (HTTP 401).", "http_api_error", AgentProviderFailureDetail(status = 401))
        compose.setContent { OmnesisTheme { AnswerFailureCard(failure) { opened += 1 } } }
        compose.onNodeWithText(failure.message).assertDoesNotExist()
        compose.onNodeWithTag("answer-failure-remedy").performClick()
        assertEquals(1, opened)
        compose.onNodeWithText("Show details").performClick()
        compose.onNodeWithText(failure.message).assertIsDisplayed()
        compose.onNodeWithText("Hide details").performClick()
        compose.onNodeWithText(failure.message).assertDoesNotExist()
    }
}
