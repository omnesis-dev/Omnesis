// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.transport.dto.debug.BrainRun
import dev.omnesis.android.transport.dto.debug.InterestSignal
import dev.omnesis.android.transport.dto.debug.KnowledgeItem
import dev.omnesis.android.transport.dto.debug.KnowledgeWork
import dev.omnesis.android.transport.dto.debug.SpendRow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Where a run stands, as the owner reads it. */
enum class RunState { Running, Queued, Scheduled, Retrying, Completed, Gated, Failed, Unknown }

internal fun BrainRun.state(now: Long): RunState {
    val due = nextAttemptAt ?: fireAt ?: 0
    return when {
        status == "completed" && gateVerdict == "skip" -> RunState.Gated
        status == "completed" -> RunState.Completed
        status == "failed" -> RunState.Failed
        running -> RunState.Running
        status != "pending" -> RunState.Unknown
        due > now -> if (attempts > 0) RunState.Retrying else RunState.Scheduled
        else -> RunState.Queued
    }
}

/** One thing a recorded run said, thought or did, in order. */
sealed interface TranscriptStep {
    data class Said(val text: String) : TranscriptStep
    data class Thought(val text: String) : TranscriptStep
    data class Called(
        val id: String,
        val tool: String,
        val summary: String?,
        val arguments: JsonElement?,
        val result: JsonElement? = null,
    ) : TranscriptStep
    data class Failed(val message: String) : TranscriptStep
}

/**
 * The steps of a recorded run. Text that arrived in pieces is joined, and each tool call carries
 * its result. An event this build does not know is passed over.
 */
internal fun transcriptSteps(events: List<JsonElement>): List<TranscriptStep> {
    val steps = mutableListOf<TranscriptStep>()
    for (event in events) {
        val body = event as? JsonObject ?: continue
        val payload = body["payload"] as? JsonObject ?: continue
        when (body.text("type")) {
            "agent.text.delta" -> payload.text("delta")?.let { piece ->
                val last = steps.lastOrNull()
                if (last is TranscriptStep.Said) steps[steps.lastIndex] = TranscriptStep.Said(last.text + piece)
                else steps += TranscriptStep.Said(piece)
            }
            "agent.thinking.delta" -> payload.text("delta")?.let { piece ->
                val last = steps.lastOrNull()
                if (last is TranscriptStep.Thought) steps[steps.lastIndex] = TranscriptStep.Thought(last.text + piece)
                else steps += TranscriptStep.Thought(piece)
            }
            "agent.tool.start" -> steps += TranscriptStep.Called(
                id = payload.text("toolCallId").orEmpty(),
                tool = payload.text("tool").orEmpty(),
                summary = payload.text("argsSummary")?.takeIf { it.isNotBlank() },
                arguments = payload["args"].present(),
            )
            "agent.tool.result" -> {
                val id = payload.text("toolCallId")
                val at = steps.indexOfLast { it is TranscriptStep.Called && it.id == id }
                if (at >= 0) steps[at] = (steps[at] as TranscriptStep.Called).copy(result = payload["result"].present())
            }
            "agent.error" -> (payload.text("message") ?: payload.text("code"))?.let { steps += TranscriptStep.Failed(it) }
        }
    }
    return steps
}

internal fun JsonObject.text(name: String): String? = (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonElement?.present(): JsonElement? = takeIf { it != null && it != JsonNull && it != JsonObject(emptyMap()) }

/** Page text without the tags that tie a passage to its claim; the claims are listed on their own. */
internal fun withoutClaimTags(markdown: String): String = markdown.replace(Regex("</?claim\\b[^>]*>"), "")

/** The work that has not been done yet, most pressing first. */
internal fun List<KnowledgeWork>.waiting(): List<KnowledgeWork> {
    val order = listOf("immediate", "soon", "routine")
    return filter { it.status == "pending" && it.count > 0 }
        .groupBy { it.tier to it.reason }
        .map { (_, same) -> same.first().copy(count = same.sumOf { it.count }) }
        .sortedWith(compareBy({ order.indexOf(it.tier).let { at -> if (at < 0) order.size else at } }, { it.reason }))
}

/** What the Brain used on one kind of work, over the days asked about. */
data class SpendByWork(val label: String, val runs: Long, val promptTokens: Long, val completionTokens: Long) {
    val tokens: Long get() = promptTokens + completionTokens
}

internal fun List<SpendRow>.byWork(): List<SpendByWork> =
    groupBy { it.mechanism }
        .map { (mechanism, rows) ->
            SpendByWork(
                label = rows.firstNotNullOfOrNull { it.mechanismLabel?.takeIf(String::isNotBlank) } ?: humanizeCode(mechanism),
                runs = rows.sumOf { it.runs },
                promptTokens = rows.sumOf { it.promptTokens },
                completionTokens = rows.sumOf { it.completionTokens },
            )
        }
        .sortedByDescending { it.tokens }

/** Tokens used on each day that has any, oldest first. */
internal fun List<SpendRow>.byDay(): List<Pair<String, Long>> =
    groupBy { it.day }.map { (day, rows) -> day to rows.sumOf { it.promptTokens + it.completionTokens } }.sortedBy { it.first }

/** Whether this validity says the information a page stands on changed since it was written. */
internal fun String.needsReview(): Boolean = isNotBlank() && this != "current"

/** The pages whose title or text contains [text], and only those waiting for a review when [onlyReview]. */
internal fun List<KnowledgeItem>.matching(text: String, onlyReview: Boolean): List<KnowledgeItem> {
    val wanted = text.trim()
    return filter { item ->
        (!onlyReview || item.validity.needsReview()) &&
            (item.title.contains(wanted, ignoreCase = true) || item.plainText.contains(wanted, ignoreCase = true))
    }
}

/** The signals about [text], and only those that point one way when [interested] is set. */
internal fun List<InterestSignal>.matching(text: String, interested: Boolean?): List<InterestSignal> {
    val wanted = text.trim()
    return filter { signal ->
        (interested == null || (signal.polarity > 0) == interested) &&
            (signal.text.contains(wanted, ignoreCase = true) || signal.note.orEmpty().contains(wanted, ignoreCase = true))
    }
}
