// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import dev.omnesis.android.transport.dto.debug.BootstrapBacklog
import dev.omnesis.android.transport.dto.debug.BootstrapStatus
import dev.omnesis.android.transport.dto.debug.BrainRun
import dev.omnesis.android.transport.dto.debug.InterestSignal
import dev.omnesis.android.transport.dto.debug.KnowledgeItem
import dev.omnesis.android.transport.dto.debug.KnowledgeWork
import dev.omnesis.android.transport.dto.debug.SpendRow
import java.time.LocalDate
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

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
        .sortedWith(compareBy({ order.indexOf(it.tier).let { at -> if (at < 0) order.size else at } }, { it.reason }, { it.readiness }))
}

/** When a task is due: how firmly ([kind]), the day if there is one, and what the agent noted about it. */
data class BrainDeadline(val kind: String, val day: LocalDate?, val note: String?)

/** Reads the deadline of a task, which is a date or an object around one. `null` when it has none. */
internal fun taskDeadline(value: JsonElement?): BrainDeadline? {
    val written = when (value) {
        is JsonPrimitive -> value.takeIf { it.isString }?.content ?: return null
        is JsonObject -> value.text("date") ?: value.text("at") ?: value.text("end")
        else -> return null
    }
    val fields = value as? JsonObject
    return BrainDeadline(
        kind = fields?.text("type") ?: fields?.text("kind") ?: "",
        // The day a time falls on is how it starts, whether or not a time follows.
        day = written?.let { runCatching { LocalDate.parse(it.take(ISO_DAY_LENGTH)) }.getOrNull() },
        note = fields?.text("note")?.takeIf { it.isNotBlank() },
    )
}

private const val ISO_DAY_LENGTH = 10

private fun KnowledgeItem.field(name: String): JsonElement? = (canonicalFields as? JsonObject)?.get(name)

/** Where a task or an observation of the library stands. Pages have no state. */
internal val KnowledgeItem.state: String? get() = (field("state") as? JsonPrimitive)?.takeIf { it.isString }?.content
internal val KnowledgeItem.importance: Double? get() = number("importance")
internal val KnowledgeItem.deadline: BrainDeadline? get() = taskDeadline(field("deadline"))

internal fun KnowledgeItem.number(name: String): Double? = (field(name) as? JsonPrimitive)?.doubleOrNull

/** How the tasks of the library are ordered. */
enum class TaskSort { Updated, Deadline, Importance }

internal fun List<KnowledgeItem>.ordered(by: TaskSort): List<KnowledgeItem> = when (by) {
    TaskSort.Updated -> sortedByDescending { it.updatedAt ?: 0 }
    TaskSort.Deadline -> sortedBy { it.deadline?.day ?: LocalDate.MAX }
    TaskSort.Importance -> sortedByDescending { it.importance ?: 0.0 }
}

/**
 * Days until [remaining] documents are read at the pace the owner allows. `null` when nothing is
 * being read or about to be, and the pace would promise what will not happen.
 */
internal fun BootstrapStatus.daysToRead(remaining: Long): Long? {
    val perDay = settings?.maxRunsPerDay?.takeIf { it > 0 } ?: return null
    if (state != "running" && state != "unstarted") return null
    val allowed = settings?.maxRuns?.let { (it - totalEnqueued).coerceAtLeast(0) } ?: remaining
    return minOf(remaining, allowed).takeIf { it > 0 }?.let { (it + perDay - 1) / perDay }
}

/** Whether counting again now would give another count than this one. */
internal fun BootstrapBacklog.canRecount(now: Long): Boolean = (staleAfter ?: 0) <= now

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
