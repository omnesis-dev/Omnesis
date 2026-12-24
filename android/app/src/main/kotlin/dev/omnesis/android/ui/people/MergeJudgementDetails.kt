// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Balance
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.MergeDecisionInspection
import dev.omnesis.android.transport.dto.MergeJudgement
import java.text.NumberFormat
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

// MARK: - What the judge decided

internal enum class JudgementTone { POSITIVE, NEUTRAL, WARNING }

/** How one lane of the merge judge reads: a short label, and what happened because of it. */
internal enum class JudgementOutcome(
    @StringRes val label: Int,
    @StringRes val sentence: Int,
    val tone: JudgementTone,
) {
    MERGED(R.string.judge_merge_label, R.string.judge_merge_sentence, JudgementTone.POSITIVE),
    WOULD_MERGE(R.string.judge_merge_shadow_label, R.string.judge_shadow_sentence, JudgementTone.NEUTRAL),
    DISMISSED(R.string.judge_distinct_label, R.string.judge_distinct_sentence, JudgementTone.NEUTRAL),
    WOULD_DISMISS(R.string.judge_distinct_shadow_label, R.string.judge_shadow_sentence, JudgementTone.NEUTRAL),
    UNSURE(R.string.judge_unsure_label, R.string.judge_unsure_sentence, JudgementTone.WARNING),
    WOULD_BE_UNSURE(R.string.judge_unsure_label, R.string.judge_shadow_sentence, JudgementTone.NEUTRAL),
    MERGE_HELD(R.string.judge_merge_held_label, R.string.judge_merge_held_sentence, JudgementTone.WARNING),
    DISTINCT_HELD(R.string.judge_distinct_held_label, R.string.judge_distinct_held_sentence, JudgementTone.WARNING),
    UNAVAILABLE(R.string.judge_unavailable_label, R.string.judge_unavailable_sentence, JudgementTone.WARNING),
}

/** Null for a lane this build does not know, which shows the gateway's own word instead. */
internal fun judgementOutcome(judgement: MergeJudgement): JudgementOutcome? {
    val shadow = judgement.enforced == false
    return when (judgement.lane) {
        "merge" -> if (shadow) JudgementOutcome.WOULD_MERGE else JudgementOutcome.MERGED
        "distinct" -> if (shadow) JudgementOutcome.WOULD_DISMISS else JudgementOutcome.DISMISSED
        "unsure" -> if (shadow) JudgementOutcome.WOULD_BE_UNSURE else JudgementOutcome.UNSURE
        "merge-held" -> JudgementOutcome.MERGE_HELD
        "distinct-held" -> JudgementOutcome.DISTINCT_HELD
        "unavailable" -> JudgementOutcome.UNAVAILABLE
        else -> null
    }
}

// MARK: - The request and answer behind it

/** A request and answer read into plain rows, whichever store the gateway found them in. */
internal data class DecisionPayload(
    val state: List<Field>,
    val questions: List<Question>,
    val answeredBy: String?,
    val answers: List<Answer>,
    val hasRequest: Boolean,
    val hasResponse: Boolean,
    val failure: String?,
    /** The ledger's kept copy rather than the exact capture. */
    val retained: Boolean,
    val redacted: Boolean,
) {
    /** [name] is null where the request carried one block of text. */
    data class Field(val name: String?, val value: String)
    data class Question(val id: String, val instructions: String?, val criteria: List<Field>)
    data class Answer(
        val id: String,
        val kind: Kind,
        val confidence: Double?,
        val explanation: String?,
        val probabilities: List<Probability>,
    )
    data class Probability(val key: String, val description: String?, val share: Double)

    sealed interface Kind {
        data class Yes(val share: Double?) : Kind
        data class Choice(val value: String) : Kind
        data class Score(val value: Double?) : Kind
    }
}

/** Null when the gateway holds neither the exact capture nor a kept copy. */
internal fun decisionPayload(inspection: MergeDecisionInspection): DecisionPayload? {
    inspection.retained?.let {
        return readDecision(it.request, it.response, null, retained = true, redacted = it.requestFidelity == "redacted")
    }
    val input = inspection.input?.takeIf { it.availability == "available" } ?: return null
    return readDecision(input.request, input.response, input.error, retained = false, redacted = false)
}

private fun readDecision(
    request: JsonElement?,
    response: JsonElement?,
    error: JsonElement?,
    retained: Boolean,
    redacted: Boolean,
): DecisionPayload {
    val body = request as? JsonObject
    val questions = (body?.get("questions") as? JsonObject).orEmpty()
    val answer = response as? JsonObject
    return DecisionPayload(
        state = when (val state = body?.get("state")) {
            null, JsonNull -> emptyList()
            is JsonObject -> state.map { (name, value) -> DecisionPayload.Field(name, value.prose()) }
            else -> listOf(DecisionPayload.Field(null, state.prose()))
        },
        questions = questions.map { (id, value) ->
            val question = value as? JsonObject
            DecisionPayload.Question(id, question?.get("instructions")?.proseOrNull(), criteriaOf(question))
        },
        answeredBy = answer?.get("model")?.proseOrNull(),
        answers = (answer?.get("answers") as? JsonObject).orEmpty().map { (id, value) ->
            readAnswer(id, value as? JsonObject, criteriaOf(questions[id] as? JsonObject))
        },
        hasRequest = request != null && request !is JsonNull,
        hasResponse = response != null && response !is JsonNull,
        failure = error?.proseOrNull(),
        retained = retained,
        redacted = redacted,
    )
}

/** Criteria come as a list, whose positions name them, or as an object keyed by answer. */
private fun criteriaOf(question: JsonObject?): List<DecisionPayload.Field> =
    when (val criteria = question?.get("criteria")) {
        is JsonArray -> criteria.mapIndexed { index, value -> DecisionPayload.Field(index.toString(), value.prose()) }
        is JsonObject -> criteria.map { (key, value) -> DecisionPayload.Field(key, value.proseOrNull().orEmpty()) }
        else -> emptyList()
    }

private fun readAnswer(id: String, answer: JsonObject?, criteria: List<DecisionPayload.Field>): DecisionPayload.Answer {
    fun number(key: String) = (answer?.get(key) as? JsonPrimitive)?.doubleOrNull
    return DecisionPayload.Answer(
        id = id,
        kind = when (answer?.get("type")?.proseOrNull()) {
            "noul" -> DecisionPayload.Kind.Yes(number("noul"))
            "choice" -> DecisionPayload.Kind.Choice(answer["choice"]?.proseOrNull().orEmpty())
            else -> DecisionPayload.Kind.Score(number("score"))
        },
        confidence = number("confidence"),
        explanation = answer?.get("explanation")?.proseOrNull(),
        probabilities = (answer?.get("probabilities") as? JsonObject).orEmpty().mapNotNull { (key, value) ->
            val share = (value as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
            val description = criteria.firstOrNull { it.name == key }?.value?.takeIf { it.isNotBlank() }
            DecisionPayload.Probability(key, description, share)
        },
    )
}

private fun JsonElement.prose(): String = (this as? JsonPrimitive)?.content ?: toString()

private fun JsonElement.proseOrNull(): String? = when (this) {
    JsonNull -> null
    is JsonPrimitive -> contentOrNull
    else -> toString()
}?.takeIf { it.isNotBlank() }

// MARK: - UI

/**
 * One merge-judge decision: what it concluded, its score against the threshold, and on
 * demand the request it was sent and the answer it gave.
 */
@Composable
internal fun MergeJudgementCard(
    judgement: MergeJudgement,
    loadDecision: suspend (String) -> MergeDecisionInspection,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val outcome = judgementOutcome(judgement)
    val tint = when (outcome?.tone) {
        JudgementTone.POSITIVE -> c.success
        JudgementTone.WARNING -> c.warning
        else -> c.textSecondary
    }
    var open by remember(judgement.id) { mutableStateOf(false) }
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.bgPrimary)
            .border(1.dp, c.borderLight, RoundedCornerShape(OmRadius.medium))
            .padding(OmSpacing.sm),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(Icons.Outlined.Balance, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(14.dp))
            Text(stringResource(R.string.judge_title), fontSize = 11.sp, color = c.textMuted)
            Text(
                outcome?.let { stringResource(it.label) } ?: judgement.verdict ?: judgement.lane.orEmpty(),
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                color = tint,
            )
        }
        judgementScoreLine(judgement)?.let {
            Text(it, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = c.textMuted)
        }
        outcome?.let { Text(stringResource(it.sentence), fontSize = 12.sp, color = c.textSecondary) }
        Row(
            Modifier.fillMaxWidth().clickable { open = !open }.padding(vertical = OmSpacing.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.xs),
        ) {
            Text(
                stringResource(R.string.judge_payload_summary),
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = c.accent,
            )
            Icon(
                if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = c.accent,
                modifier = Modifier.size(16.dp),
            )
        }
        if (open) DecisionLoader(judgement.id, loadDecision)
    }
}

@Composable
private fun judgementScoreLine(judgement: MergeJudgement): String? {
    val score = judgement.score ?: return null
    val number = NumberFormat.getNumberInstance().apply { minimumFractionDigits = 2; maximumFractionDigits = 2 }
    val threshold = judgement.threshold
        ?: return "${stringResource(R.string.judge_score)} ${number.format(score)}"
    val sign = if (score >= threshold) "≥" else "<"
    return "${stringResource(R.string.judge_score)} ${number.format(score)} $sign " +
        "${stringResource(R.string.judge_threshold)} ${number.format(threshold)}"
}

private sealed interface DecisionLoad {
    data object Loading : DecisionLoad
    data object Failed : DecisionLoad
    /** A gateway that keeps no such record, or has dropped this one. */
    data object Missing : DecisionLoad
    data class Loaded(val inspection: MergeDecisionInspection) : DecisionLoad
}

@Composable
private fun DecisionLoader(id: String, load: suspend (String) -> MergeDecisionInspection) {
    val c = OmTheme.colors
    var state by remember(id) { mutableStateOf<DecisionLoad>(DecisionLoad.Loading) }
    LaunchedEffect(id) {
        state = try {
            DecisionLoad.Loaded(load(id))
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: GatewayException.NotFound) {
            DecisionLoad.Missing
        } catch (_: Exception) {
            DecisionLoad.Failed
        }
    }
    when (val current = state) {
        DecisionLoad.Loading -> Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            OmSpinner(color = c.accent, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
            Text(stringResource(R.string.judge_payload_loading), fontSize = 12.sp, color = c.textMuted)
        }
        DecisionLoad.Failed ->
            Text(stringResource(R.string.judge_payload_error), fontSize = 12.sp, color = c.danger)
        DecisionLoad.Missing -> DecisionNote(R.string.judge_payload_none)
        is DecisionLoad.Loaded -> DecisionBody(current.inspection)
    }
}

@Composable
internal fun DecisionBody(inspection: MergeDecisionInspection) {
    val payload = remember(inspection) { decisionPayload(inspection) }
    if (payload == null) {
        DecisionNote(
            if (inspection.input?.availability == "oversized") R.string.judge_payload_oversized
            else R.string.judge_payload_unavailable,
        )
        return
    }
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (payload.retained) DecisionNote(R.string.judge_payload_retained)
        if (payload.redacted) DecisionNote(R.string.judge_payload_redacted)
        if (payload.hasRequest) {
            DecisionHeading(stringResource(R.string.judge_request_sent))
            if (payload.state.isNotEmpty()) {
                DecisionSubheading(stringResource(R.string.judge_state))
                payload.state.forEach { DecisionField(it) }
            }
            payload.questions.forEach { question ->
                DecisionSubheading(stringResource(R.string.judge_question, question.id))
                question.instructions?.let { DecisionText(it) }
                question.criteria.forEach { DecisionField(it) }
            }
        } else {
            DecisionNote(R.string.judge_no_request)
        }
        if (payload.hasResponse) {
            DecisionHeading(stringResource(R.string.judge_answer_received))
            payload.answeredBy?.let {
                Text(stringResource(R.string.judge_answered_by, it), fontSize = 11.sp, color = c.textMuted)
            }
            payload.answers.forEach { DecisionAnswer(it) }
        } else {
            DecisionNote(R.string.judge_no_answer)
        }
        payload.failure?.let {
            DecisionHeading(stringResource(R.string.judge_recorded_failure))
            DecisionText(it)
        }
    }
}

@Composable
private fun DecisionAnswer(answer: DecisionPayload.Answer) {
    val c = OmTheme.colors
    val percent = NumberFormat.getPercentInstance()
    val value = when (val kind = answer.kind) {
        is DecisionPayload.Kind.Yes -> "${stringResource(R.string.judge_yes)} ${kind.share?.let(percent::format) ?: "—"}"
        is DecisionPayload.Kind.Choice -> kind.value
        is DecisionPayload.Kind.Score -> "${stringResource(R.string.judge_score)} " +
            (kind.value?.let { NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 }.format(it) } ?: "—")
    }
    val confidence = answer.confidence?.let { " · ${stringResource(R.string.judge_confidence)} ${percent.format(it)}" }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        DecisionSubheading("${answer.id} · $value${confidence.orEmpty()}")
        answer.explanation?.let { DecisionText(it) }
        answer.probabilities.forEach { level ->
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                    Text(
                        level.description?.let { "${level.key}  $it" } ?: level.key,
                        fontSize = 11.sp,
                        color = c.textSecondary,
                        modifier = Modifier.weight(1f),
                    )
                    Text(percent.format(level.share), fontSize = 11.sp, color = c.textPrimary)
                }
                Box(Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)).background(c.bgTertiary)) {
                    Box(
                        Modifier
                            .fillMaxWidth(level.share.coerceIn(0.0, 1.0).toFloat())
                            .height(4.dp)
                            .background(c.accent),
                    )
                }
            }
        }
    }
}

@Composable
private fun DecisionField(field: DecisionPayload.Field) {
    val c = OmTheme.colors
    Column {
        field.name?.let { Text(it, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = c.textMuted) }
        if (field.value.isNotBlank()) DecisionText(field.value)
    }
}

@Composable
private fun DecisionHeading(text: String) =
    Text(text, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = OmTheme.colors.textPrimary)

@Composable
private fun DecisionSubheading(text: String) =
    Text(text, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = OmTheme.colors.textSecondary)

@Composable
private fun DecisionText(text: String) =
    Text(text, fontSize = 12.sp, lineHeight = 17.sp, color = OmTheme.colors.textPrimary)

@Composable
private fun DecisionNote(@StringRes text: Int) =
    Text(stringResource(text), fontSize = 12.sp, color = OmTheme.colors.textMuted)
