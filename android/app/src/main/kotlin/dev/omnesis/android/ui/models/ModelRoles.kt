// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.ModelsOverview

/*
 * The gateway names and describes what models are used for in English only. The roles this app
 * knows are said in its own language; one it does not know keeps the gateway's words.
 */

/** What [role] is called; [fromGateway] names one this app does not know. */
@Composable
internal fun modelRoleTitle(role: String, fromGateway: String? = null): String =
    roleTitle(role)?.let { stringResource(it) } ?: fromGateway?.takeIf { it.isNotBlank() } ?: role

/** What the model of [cap] is used for. */
@Composable
internal fun modelRoleDescription(cap: CapabilityMeta, overview: ModelsOverview): String {
    val about = stringResource(roleAbout(cap.role) ?: return cap.description)
    // Only an experimental gateway lists experimental roles, and only there does the decision model do more.
    val doesMore = cap.role == DecisionSetup.ROLE && overview.capabilities.any { it.experimental }
    return if (doesMore) about + " " + stringResource(R.string.model_role_decision_about_experimental) else about
}

private fun roleTitle(role: String): Int? = when (role) {
    "embedder" -> R.string.model_role_embedder
    "image-embedder" -> R.string.model_role_image_search
    "image-captioner" -> R.string.model_role_image_descriptions
    "agent" -> R.string.model_role_agent
    "privacy-reviewer" -> R.string.model_role_privacy_reviewer
    "transcriber" -> R.string.model_role_transcriber
    "ocr" -> R.string.model_role_ocr
    "background-agent" -> R.string.model_role_brain_agent
    "watch-compiler" -> R.string.model_role_watch_compiler
    "watch-judge" -> R.string.model_role_watch_judge
    "entailment-verifier" -> R.string.model_role_entailment_verifier
    "speech-to-speech" -> R.string.model_role_speech_to_speech
    "decision" -> R.string.model_role_decision
    else -> null
}

private fun roleAbout(role: String): Int? = when (role) {
    "embedder" -> R.string.model_role_embedder_about
    "image-embedder" -> R.string.model_role_image_search_about
    "image-captioner" -> R.string.model_role_image_descriptions_about
    "agent" -> R.string.model_role_agent_about
    "privacy-reviewer" -> R.string.model_role_privacy_reviewer_about
    "transcriber" -> R.string.model_role_transcriber_about
    "ocr" -> R.string.model_role_ocr_about
    "background-agent" -> R.string.model_role_brain_agent_about
    "watch-compiler" -> R.string.model_role_watch_compiler_about
    "watch-judge" -> R.string.model_role_watch_judge_about
    "entailment-verifier" -> R.string.model_role_entailment_verifier_about
    "speech-to-speech" -> R.string.model_role_speech_to_speech_about
    "decision" -> R.string.model_role_decision_about
    else -> null
}
