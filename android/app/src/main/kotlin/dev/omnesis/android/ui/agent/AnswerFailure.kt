// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmFailureDetailLine
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmTheme

/**
 * Why an answer failed, in the owner's words. The desktop apps say the same sentences
 * (`packages/desktop-ui/src/screens/ask/failures.ts`).
 */
internal data class AnswerFailure(@StringRes val message: Int, val remedy: Remedy? = null) {
    /** What puts it right on the page of AI models: another model, or the service's own key or account. */
    enum class Remedy(@StringRes val action: Int) {
        MODEL(R.string.agent_failure_choose_model),
        SERVICE(R.string.agent_failure_open_settings),
    }
}

private val MODEL_CODES = setOf(
    "remote_inference_disabled", "model_not_allowed", "model_unavailable", "no_model", "model_not_configured", "agent_unconfigured",
)

/** Codes that say more than the status they came with. */
private val LIMITED_CODES = setOf("anthropic_usage_limited", "codex_usage_limited", "claude_code_usage_limited")
private val SIGNED_OUT_CODES = setOf("codex_not_authenticated", "claude_code_not_authenticated")
private val STATUS_IN_MESSAGE = Regex("""\(HTTP (\d{3})\)""")

internal fun answerFailure(failure: AgentTurnFailure): AnswerFailure {
    if (failure.code in MODEL_CODES) return AnswerFailure(R.string.agent_failure_model_unusable, AnswerFailure.Remedy.MODEL)
    if (failure.code in LIMITED_CODES) return AnswerFailure(R.string.agent_failure_usage_limit)
    return when (failureStatus(failure)) {
        401, 403 -> AnswerFailure(R.string.agent_failure_key_refused, AnswerFailure.Remedy.SERVICE)
        402 -> AnswerFailure(R.string.agent_failure_out_of_credit, AnswerFailure.Remedy.SERVICE)
        404 -> AnswerFailure(R.string.agent_failure_model_gone, AnswerFailure.Remedy.MODEL)
        429 -> AnswerFailure(R.string.agent_failure_busy)
        else -> AnswerFailure(failureSentence(failure.code))
    }
}

/** The status a failure stands for. A used-up account is also reported as too many requests. */
private fun failureStatus(failure: AgentTurnFailure): Int? = when {
    failure.provider?.code == "insufficient_quota" || failure.provider?.type == "insufficient_quota" -> 402
    failure.code in SIGNED_OUT_CODES -> 401
    // An answer read back from history carries the status only in its message.
    else -> failure.provider?.status ?: STATUS_IN_MESSAGE.find(failure.message)?.groupValues?.get(1)?.toInt()
}

@StringRes
private fun failureSentence(code: String?): Int = when (code) {
    "context_window_exceeded" -> R.string.agent_failure_too_long
    "session_busy" -> R.string.agent_failure_session_busy
    "output_truncated" -> R.string.agent_failure_cut_off
    "http_api_error", "anthropic_api_error", "http_protocol_mismatch", "provider_error", "agent_unavailable", "http_empty_response",
    -> R.string.agent_failure_no_answer
    "http_request_error" -> R.string.agent_failure_unreachable
    "http_request_timeout" -> R.string.agent_failure_timeout
    "http_stream_error", "anthropic_stream_error" -> R.string.agent_failure_connection_cut
    else -> R.string.agent_failure_other
}

/** A failed answer: what happened, what puts it right, and the technical reason one tap away. */
@Composable
internal fun AnswerFailureCard(failure: AgentTurnFailure, onOpenModels: (() -> Unit)?) {
    val c = OmTheme.colors
    val explained = answerFailure(failure)
    var showsDetails by rememberSaveable { mutableStateOf(false) }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.danger.copy(alpha = 0.08f))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(Icons.Filled.Warning, contentDescription = null, tint = c.danger, modifier = Modifier.padding(top = 2.dp).size(16.dp))
            Text(stringResource(explained.message), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        }
        Column(Modifier.padding(start = 24.dp)) {
            if (explained.remedy != null && onOpenModels != null) {
                OutlinedButton(onClick = onOpenModels, modifier = Modifier.testTag("answer-failure-remedy")) {
                    Text(stringResource(explained.remedy.action), color = c.accent)
                }
            }
            Text(
                stringResource(if (showsDetails) R.string.agent_failure_hide_details else R.string.agent_failure_show_details),
                style = MaterialTheme.typography.labelMedium,
                color = c.textSecondary,
                modifier = Modifier
                    .clickable(role = Role.Button) { showsDetails = !showsDetails }
                    .heightIn(min = 48.dp)
                    .wrapContentHeight(),
            )
            if (showsDetails) {
                Text(failure.message, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                OmFailureDetailLine(failure.code, failure.providerDetail)
            }
        }
    }
}
