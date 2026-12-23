// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto.debug

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

// `/admin/brain/*` and `/admin/cognition/*` — what the Brain ran, what it knows, and what it cost.

@Serializable
data class PageInfo(val hasMore: Boolean = false, val nextCursor: String? = null)

/** One page of a Brain list. The cursor travels in [pageInfo] or beside the items, by route. */
@Serializable
data class BrainPage<T>(
    val items: List<T> = emptyList(),
    val pageInfo: PageInfo? = null,
    @SerialName("nextCursor") private val topCursor: String? = null,
) {
    val nextCursor: String? get() = pageInfo?.nextCursor ?: topCursor
}

@Serializable
data class BrainCounts(
    val queuedRuns: Int = 0,
    val totalRuns: Int = 0,
    val openLoops: Int = 0,
    val openObservations: Int = 0,
    val failedRuns24h: Int = 0,
)

/** Why a run started. Only the discriminator is named; the rest varies by trigger. */
@Serializable
data class BrainTrigger(val type: String = "")

@Serializable
data class BrainRunUsage(
    val promptTokens: Long = 0,
    val completionTokens: Long = 0,
    val cacheReadTokens: Long = 0,
    val toolCalls: Int = 0,
    val toolErrors: Int = 0,
)

@Serializable
data class BrainRun(
    val id: String,
    val kind: String = "",
    val status: String = "",
    val running: Boolean = false,
    val attempts: Int = 0,
    val trigger: BrainTrigger? = null,
    val lastError: String? = null,
    val enqueuedAt: WireInstant? = null,
    /** When a scheduled run is due; [nextAttemptAt] says the same for a run being retried. */
    val fireAt: WireInstant? = null,
    val nextAttemptAt: WireInstant? = null,
    val lastAttemptAt: WireInstant? = null,
    val completedAt: WireInstant? = null,
    val usage: BrainRunUsage? = null,
    val gateVerdict: String? = null,
)

@Serializable
data class BrainPulse(
    val counts: BrainCounts = BrainCounts(),
    val runningRuns: List<BrainRun> = emptyList(),
    val upcomingRuns: List<BrainRun> = emptyList(),
    val recentSettledRuns: List<BrainRun> = emptyList(),
)

@Serializable
data class BrainRunKind(val kind: String, val label: String = "", val description: String = "")

@Serializable
data class DecisionSubject(val id: String? = null, val title: String? = null, val kind: String? = null)

@Serializable
data class DecisionInput(
    val availability: String = "",
    val request: JsonElement? = null,
    val response: JsonElement? = null,
    val error: String? = null,
)

/**
 * One judgement of the decision model. The run ledger and the knowledge ledger share it: the
 * first carries [verdict] and [request], the second [recommendation] and [input].
 */
@Serializable
data class BrainDecision(
    val id: String = "",
    val purpose: String = "",
    val verdict: String? = null,
    val recommendation: String? = null,
    val score: Double? = null,
    val threshold: Double? = null,
    val modelId: String? = null,
    val runId: String? = null,
    val latencyMs: Double? = null,
    val inputTokens: Long? = null,
    val createdAt: WireInstant? = null,
    val subjectRef: DecisionSubject? = null,
    val subjectDoc: DecisionSubject? = null,
    val documentId: String? = null,
    val error: String? = null,
    val request: JsonElement? = null,
    val response: JsonElement? = null,
    val input: DecisionInput? = null,
) {
    val outcome: String? get() = verdict ?: recommendation
    val title: String? get() = (subjectRef ?: subjectDoc)?.title?.takeIf { it.isNotBlank() }
    val judgedInput: JsonElement? get() = input?.request ?: request
    val judgedOutput: JsonElement? get() = input?.response ?: response
}

@Serializable
data class TranscriptRef(val fileName: String, val attempt: Int = 1, val finishedAt: WireInstant? = null)

@Serializable
data class BrainRunDetail(
    val run: BrainRun,
    val decisions: List<BrainDecision> = emptyList(),
    val knowledgeDecisions: List<BrainDecision> = emptyList(),
    val transcripts: List<TranscriptRef> = emptyList(),
)

@Serializable
data class BrainTranscript(
    val prompt: String = "",
    val events: List<JsonElement> = emptyList(),
    val finalText: String = "",
    val outcome: String = "",
    val errorMessage: String? = null,
    val model: JsonElement? = null,
) {
    val modelName: String? get() = (model as? JsonPrimitive)?.takeIf { it.isString }?.content
}

@Serializable
data class BrainTranscriptResponse(val transcript: BrainTranscript)

@Serializable
data class BrainObservation(
    val id: String,
    val state: String = "",
    val closeReason: String? = null,
    val summary: String = "",
    val why: String? = null,
    val windowStart: WireInstant? = null,
    val relevantUntil: WireInstant? = null,
    val scores: ObservationScores? = null,
    val createdAt: WireInstant? = null,
    val updatedAt: WireInstant? = null,
)

@Serializable
data class ObservationScores(
    val consequence: Double? = null,
    val timing: Double? = null,
    val alreadyKnown: Double? = null,
)

@Serializable
data class RelatedLoop(val id: String = "", val title: String? = null, val state: String? = null)

@Serializable
data class BrainObservationDetail(
    val observation: BrainObservation,
    val relatedLoops: List<RelatedLoop> = emptyList(),
    val decisions: List<BrainDecision> = emptyList(),
)

/** A person a task names. [name] is `null` for one the gateway could not tell. */
@Serializable
data class PersonRef(val id: String = "", val name: String? = null)

/** A task as the Brain holds it. [deadline] keeps the shape the agent gave it. */
@Serializable
data class BrainTask(
    val id: String,
    val state: String = "",
    val title: String = "",
    val description: String = "",
    val deadline: JsonElement? = null,
    val createdByRun: String = "",
    val actors: List<PersonRef> = emptyList(),
    val involved: List<PersonRef> = emptyList(),
    val docs: List<DecisionSubject> = emptyList(),
    val blockedBy: List<String> = emptyList(),
    val confidence: Double? = null,
    val importance: Double? = null,
    val createdAt: WireInstant? = null,
    val lastUpdate: WireInstant? = null,
    val lastDecayCheck: WireInstant? = null,
    val decayCheckCount: Int = 0,
)

@Serializable
data class Workflow(val label: String = "", val version: Int = 0)

/** The run that made something. [workflow] is `null` for a run from before runs were recorded. */
@Serializable
data class Provenance(val workflow: Workflow? = null, val modelId: String? = null, val settledAt: WireInstant? = null)

@Serializable
data class BrainTaskDetail(val loop: BrainTask, val provenance: Provenance? = null)

/** One change of a task, and the run that made it. */
@Serializable
data class TaskLedgerEntry(
    val seq: Long,
    val runId: String = "",
    val at: WireInstant? = null,
    val note: String = "",
)

/** A page of the library. [canonicalFields] differ by kind, so they are read by name. */
@Serializable
data class KnowledgeItem(
    val id: String,
    val kind: String = "",
    val libraryType: String = "",
    val title: String = "",
    val plainText: String = "",
    val updatedAt: WireInstant? = null,
    val validity: String = "",
    val canonicalFields: JsonElement? = null,
)

@Serializable
data class KnowledgeClaim(val id: String = "", val text: String = "", val verification: String = "")

@Serializable
data class KnowledgeNode(
    val id: String,
    val kind: String = "",
    val title: String = "",
    val markdown: String = "",
    val plainText: String = "",
    val revision: Int = 0,
    val validity: String = "",
    val claims: List<KnowledgeClaim> = emptyList(),
    val createdAt: WireInstant? = null,
    val updatedAt: WireInstant? = null,
)

@Serializable
data class KnowledgeNodeRef(val id: String = "", val kind: String = "", val title: String? = null)

@Serializable
data class KnowledgeConnection(
    val id: String = "",
    val direction: String = "",
    val relationship: String = "",
    val node: KnowledgeNodeRef = KnowledgeNodeRef(),
)

@Serializable
data class KnowledgeRevision(
    val revision: Int = 0,
    val title: String = "",
    val plainText: String = "",
    val createdAt: WireInstant? = null,
)

@Serializable
data class KnowledgeWork(
    val status: String = "",
    val tier: String = "",
    val reason: String = "",
    val count: Int = 0,
    /** What the work waits for. `null` when it only waits for its time. */
    val readiness: String? = null,
    val nextDueAt: WireInstant? = null,
)

@Serializable
data class KnowledgeStatus(val work: List<KnowledgeWork> = emptyList())

@Serializable
data class KnowledgeFrontier(val nodeId: String = "", val status: String = "", val attempts: Int = 0)

@Serializable
data class DecisionSet(val items: List<BrainDecision> = emptyList(), val truncated: Boolean = false)

/** One input waiting to be put into a maintenance batch, with what was decided about it. */
@Serializable
data class PendingWork(
    val id: String,
    val nodeId: String = "",
    val subjectRef: DecisionSubject? = null,
    val dueAt: WireInstant? = null,
    val decisions: DecisionSet = DecisionSet(),
)

@Serializable
data class KnowledgeBatch(
    val id: String,
    val runId: String? = null,
    val tier: String = "",
    val status: String = "",
    val createdAt: WireInstant? = null,
    val finishedAt: WireInstant? = null,
    val reasons: List<String> = emptyList(),
    val frontier: List<KnowledgeFrontier> = emptyList(),
    val decisions: DecisionSet = DecisionSet(),
)

@Serializable
data class BudgetBreakdown(val cacheHitRate: Double? = null)

@Serializable
data class BudgetExhausted(val reason: String? = null)

@Serializable
data class BrainBudget(
    val usedTokens: Long = 0,
    val usedRuns: Long = 0,
    val dailyTokens: Long? = null,
    val dailyRuns: Long? = null,
    val breakdown: BudgetBreakdown? = null,
    val exhausted: BudgetExhausted? = null,
)

@Serializable
data class SpendRow(
    val day: String = "",
    val mechanism: String = "",
    val mechanismLabel: String? = null,
    val modelId: String? = null,
    val runs: Long = 0,
    val promptTokens: Long = 0,
    val completionTokens: Long = 0,
)

@Serializable
data class SpendReport(val rows: List<SpendRow> = emptyList())

@Serializable
data class BootstrapOutage(val openUntil: WireInstant? = null, val lastError: String? = null)

@Serializable
data class BootstrapSettings(val maxRunsPerDay: Long? = null, val maxRuns: Long? = null)

/**
 * How reading the owner's history stands. A gateway that organizes knowledge answers with
 * `mode: "knowledge"`; an older one with its own fields. Both share the state and the reason.
 */
@Serializable
data class BootstrapStatus(
    val mode: String? = null,
    val state: String = "",
    val reason: String? = null,
    val startedAt: WireInstant? = null,
    val providerOutage: BootstrapOutage? = null,
    val settings: BootstrapSettings? = null,
    val totalEnqueued: Long = 0,
) {
    /** The gateway counts a backlog apart from the months. One that organizes knowledge does not. */
    val countsBacklog: Boolean get() = mode != "knowledge"
}

/** How many documents are left to read. [pending] says that none has been counted yet. */
@Serializable
data class BootstrapBacklog(
    val pending: Boolean = false,
    val remaining: Long? = null,
    val dateScanPending: Long = 0,
    val dateScanned: Long = 0,
    val computedAt: WireInstant? = null,
    /** Until then the gateway answers with this same count. */
    val staleAfter: WireInstant? = null,
)

@Serializable
data class BootstrapPhase(
    val considered: Long = 0,
    val gated: Long = 0,
    val deferred: Long = 0,
    val failed: Long = 0,
    val pending: Long = 0,
)

/** One month of history: [interpretation] in knowledge mode, the flat counts on older gateways. */
@Serializable
data class BootstrapMonth(
    val month: String = "",
    val interpretation: BootstrapPhase? = null,
    val reviewed: Long = 0,
    val gated: Long = 0,
    val failed: Long = 0,
    val owed: Long = 0,
    val unscanned: Long = 0,
) {
    /** Documents settled one way or another. */
    val read: Long get() = interpretation?.let { it.considered + it.gated } ?: (reviewed + gated)
    val remaining: Long
        get() = interpretation?.let { it.pending + it.deferred + it.failed } ?: (owed + unscanned + failed)
    val total: Long get() = read + remaining
}

/** The month-by-month count. It is expensive, so [pending] says that none has been taken yet. */
@Serializable
data class BootstrapTimeline(
    val pending: Boolean = false,
    val months: List<BootstrapMonth> = emptyList(),
    val computedAt: WireInstant? = null,
)

@Serializable
data class InterestCounts(val live: Int = 0, val positive: Int = 0, val negative: Int = 0, val statements: Int = 0)

@Serializable
data class InterestSignal(
    val id: String = "",
    val polarity: Int = 0,
    val kind: String = "",
    val text: String = "",
    val note: String? = null,
    val createdAt: WireInstant? = null,
    val supersededAt: WireInstant? = null,
)

@Serializable
data class WithheldSuggestion(
    val seq: Long,
    val loopId: String = "",
    val title: String = "",
    val at: WireInstant? = null,
    val note: String? = null,
)

@Serializable
data class BrainInterest(
    val counts: InterestCounts = InterestCounts(),
    val signals: List<InterestSignal> = emptyList(),
    val withheld: List<WithheldSuggestion> = emptyList(),
    /** What the gateway decided about each suggestion it compared with these signals. */
    val decisions: List<BrainDecision> = emptyList(),
)

@Serializable
data class InterestExample(
    val text: String = "",
    val note: String? = null,
    val similarity: Double? = null,
    /** `more` or `less`, on a statement. */
    val direction: String? = null,
)

@Serializable
data class InterestMatches(
    val positive: List<InterestExample> = emptyList(),
    val negative: List<InterestExample> = emptyList(),
    val statements: List<InterestExample> = emptyList(),
)

@Serializable
data class InterestLookup(val text: String = "", val result: InterestMatches? = null)

@Serializable
data class CalibrationBin(
    val lo: Double = 0.0,
    val hi: Double = 0.0,
    val n: Long = 0,
    val meanConfidence: Double? = null,
    val empiricalCorrectness: Double? = null,
    val gap: Double? = null,
)

@Serializable
data class CalibrationFamily(
    val family: String = "",
    val total: Long = 0,
    val labeled: Long = 0,
    /** How far the stated confidence is from what turned out right, on average. */
    val ece: Double? = null,
    val bins: List<CalibrationBin> = emptyList(),
)

@Serializable
data class WouldPush(
    val id: String,
    val state: String = "",
    val summary: String = "",
    val wouldPushAt: WireInstant? = null,
    val shippedAt: WireInstant? = null,
    val relevantUntil: WireInstant? = null,
)

@Serializable
data class SentBrief(val day: String = "", val sentAt: WireInstant? = null, val conversationId: String? = null)

/** An observation in a brief. [observation] is `null` once the gateway has removed it. */
@Serializable
data class BriefItem(val rank: Int = 0, val observationId: String = "", val observation: BrainObservation? = null)

/** A morning brief: when it was sent, or `null` while its items still wait. */
@Serializable
data class MorningBrief(val sent: SentBrief? = null, val items: List<BriefItem> = emptyList())

@Serializable
data class BrainNotes(val content: String = "")

@Serializable
data class CalibrationReport(val families: List<CalibrationFamily> = emptyList())
