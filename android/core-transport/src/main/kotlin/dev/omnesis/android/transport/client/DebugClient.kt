// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.DoctorReport
import dev.omnesis.android.transport.dto.OkResponse
import dev.omnesis.android.transport.dto.debug.BackgroundJobs
import dev.omnesis.android.transport.dto.debug.BootstrapBacklog
import dev.omnesis.android.transport.dto.debug.BootstrapStatus
import dev.omnesis.android.transport.dto.debug.BootstrapTimeline
import dev.omnesis.android.transport.dto.debug.BrainBudget
import dev.omnesis.android.transport.dto.debug.BrainDecision
import dev.omnesis.android.transport.dto.debug.BrainInterest
import dev.omnesis.android.transport.dto.debug.BrainNotes
import dev.omnesis.android.transport.dto.debug.BrainObservation
import dev.omnesis.android.transport.dto.debug.BrainObservationDetail
import dev.omnesis.android.transport.dto.debug.BrainPage
import dev.omnesis.android.transport.dto.debug.BrainPulse
import dev.omnesis.android.transport.dto.debug.BrainRun
import dev.omnesis.android.transport.dto.debug.BrainRunDetail
import dev.omnesis.android.transport.dto.debug.BrainRunKind
import dev.omnesis.android.transport.dto.debug.BrainTaskDetail
import dev.omnesis.android.transport.dto.debug.BrainTranscript
import dev.omnesis.android.transport.dto.debug.BrainTranscriptResponse
import dev.omnesis.android.transport.dto.debug.CalendarItemDetail
import dev.omnesis.android.transport.dto.debug.CalendarPage
import dev.omnesis.android.transport.dto.debug.CalibrationReport
import dev.omnesis.android.transport.dto.debug.CatalogResponse
import dev.omnesis.android.transport.dto.debug.CatalogTable
import dev.omnesis.android.transport.dto.debug.CatalogTableDetail
import dev.omnesis.android.transport.dto.debug.DebugJson
import dev.omnesis.android.transport.dto.debug.DebugStore
import dev.omnesis.android.transport.dto.debug.DebugWatchDefinition
import dev.omnesis.android.transport.dto.debug.DebugWatchDetail
import dev.omnesis.android.transport.dto.debug.DebugWatches
import dev.omnesis.android.transport.dto.debug.DocumentGraph
import dev.omnesis.android.transport.dto.debug.GatewayMetrics
import dev.omnesis.android.transport.dto.debug.InterestLookup
import dev.omnesis.android.transport.dto.debug.JudgeExchange
import dev.omnesis.android.transport.dto.debug.JudgeExchanges
import dev.omnesis.android.transport.dto.debug.KnowledgeBatch
import dev.omnesis.android.transport.dto.debug.KnowledgeConnection
import dev.omnesis.android.transport.dto.debug.KnowledgeItem
import dev.omnesis.android.transport.dto.debug.KnowledgeNode
import dev.omnesis.android.transport.dto.debug.KnowledgeRevision
import dev.omnesis.android.transport.dto.debug.KnowledgeStatus
import dev.omnesis.android.transport.dto.debug.MorningBrief
import dev.omnesis.android.transport.dto.debug.PendingWork
import dev.omnesis.android.transport.dto.debug.ProcessVitals
import dev.omnesis.android.transport.dto.debug.SchedulerMetrics
import dev.omnesis.android.transport.dto.debug.SpendReport
import dev.omnesis.android.transport.dto.debug.SpendRow
import dev.omnesis.android.transport.dto.debug.SqlRequest
import dev.omnesis.android.transport.dto.debug.SqlResult
import dev.omnesis.android.transport.dto.debug.TableActivity
import dev.omnesis.android.transport.dto.debug.TaskLedgerEntry
import dev.omnesis.android.transport.dto.debug.WatchHistory
import dev.omnesis.android.transport.dto.debug.WatchPath
import dev.omnesis.android.transport.dto.debug.WatchReport
import dev.omnesis.android.transport.dto.debug.WatchState
import dev.omnesis.android.transport.dto.debug.WouldPush
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.JSON_MEDIA
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.patchJson
import dev.omnesis.android.transport.http.postSegments
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.RequestBody.Companion.toRequestBody

/** The gateway's diagnostics, for the Debug area. */
val AdminClient.debug: DebugClient get() = DebugClient(http)

/**
 * Reads the gateway's diagnostics and takes the few owner actions offered beside them. A gateway
 * that lacks a feature, or has it switched off, answers its routes with
 * [GatewayException.NotFound].
 */
class DebugClient internal constructor(private val http: GatewayHttp) {
    // --- Health ---

    /** `GET /admin/doctor` — the checks the gateway runs on itself. */
    suspend fun gatewayDoctor(): DoctorReport = http.getPrivateJson(listOf("admin", "doctor"))

    // --- Calendar ---

    suspend fun calendarPage(
        fromMs: Long,
        toMs: Long,
        timeZone: String,
        kinds: Collection<String> = emptyList(),
        cursor: String? = null,
    ): CalendarPage = read(
        listOf("temporal", "window"),
        "from" to fromMs.toString(),
        "to" to toMs.toString(),
        "timeZone" to timeZone,
        "kinds" to kinds.takeIf { it.isNotEmpty() }?.joinToString(","),
        "statuses" to "active,completed",
        "limit" to CALENDAR_PAGE_LIMIT.toString(),
        "cursor" to cursor,
    )

    suspend fun calendarItem(id: String, timeZone: String): CalendarItemDetail =
        read(listOf("temporal", "items", id), "timeZone" to timeZone)

    // --- Databases ---

    /** Runs [sql]. The gateway accepts statements that read, and cancels one that takes too long. */
    suspend fun query(store: DebugStore, sql: String): SqlResult {
        val body = DebugJson.encodeToString(SqlRequest.serializer(), SqlRequest(sql)).toRequestBody(JSON_MEDIA)
        val request = http.newRequest(http.urlForSegments(store.sqlPath)).post(body).build()
        return decode(http.execute(request, readOnly = true))
    }

    suspend fun catalog(store: DebugStore): List<CatalogTable> =
        read<CatalogResponse>(listOf(store.catalogPath, "catalog")).tables

    suspend fun table(store: DebugStore, name: String): CatalogTableDetail =
        read(listOf(store.catalogPath, "catalog", name))

    suspend fun tableActivity(store: DebugStore, name: String, days: Int = 14): TableActivity =
        read(listOf(store.catalogPath, "activity", name), "days" to days.toString())

    // --- Activity ---

    suspend fun backgroundJobs(): BackgroundJobs = read(listOf("admin", "background-jobs"))

    suspend fun metrics(windowSeconds: Int): GatewayMetrics =
        read(listOf("admin", "metrics"), "window" to windowSeconds.toString())

    suspend fun schedulerMetrics(windowSeconds: Int): SchedulerMetrics =
        read(listOf("admin", "scheduler-metrics"), "window" to windowSeconds.toString())

    suspend fun processVitals(windowSeconds: Int): ProcessVitals =
        read(listOf("admin", "process-vitals"), "window" to windowSeconds.toString())

    // --- Brain ---

    suspend fun brainPulse(): BrainPulse = brain("pulse")

    suspend fun brainRunKinds(): List<BrainRunKind> = brain<BrainPage<BrainRunKind>>("run-kinds").items

    suspend fun brainRuns(kind: String?, status: String?, cursor: String?): BrainPage<BrainRun> =
        read(BRAIN + "runs", "kind" to kind, "status" to status, "limit" to PAGE_LIMIT, "cursor" to cursor)

    suspend fun brainRun(id: String): BrainRunDetail = read(BRAIN + listOf("runs", id))

    suspend fun brainTranscript(fileName: String): BrainTranscript =
        read<BrainTranscriptResponse>(BRAIN + listOf("transcripts", fileName)).transcript

    suspend fun brainObservations(state: String?, cursor: String?): BrainPage<BrainObservation> =
        read(BRAIN + "observations", "state" to state, "limit" to PAGE_LIMIT, "cursor" to cursor)

    suspend fun brainObservation(id: String): BrainObservationDetail = read(BRAIN + listOf("observations", id))

    /** The observations urgent enough that the gateway would have pushed them the same day. */
    suspend fun wouldPush(): List<WouldPush> = read<BrainPage<WouldPush>>(BRAIN + listOf("observations", "would-push")).items

    /** The brief sent on [day], written `2026-12-23`, or the latest one. */
    suspend fun morningBrief(day: String?): MorningBrief = read(BRAIN + "morning-brief", "day" to day)

    suspend fun brainTask(id: String): BrainTaskDetail = read(BRAIN + listOf("loops", id), "includeChildren" to "0")

    suspend fun brainTaskObservations(id: String, cursor: String?): BrainPage<BrainObservation> =
        read(BRAIN + listOf("loops", id, "observations"), "cursor" to cursor)

    /** The runs waiting to look at this task again. */
    suspend fun brainTaskScheduled(id: String, cursor: String?): BrainPage<BrainRun> =
        read(BRAIN + listOf("loops", id, "scheduled"), "cursor" to cursor)

    suspend fun brainTaskLedger(id: String, cursor: String?): BrainPage<TaskLedgerEntry> =
        read(BRAIN + listOf("loops", id, "ledger"), "cursor" to cursor)

    /** [status] narrows tasks and observations; the gateway refuses it for any other kind. */
    suspend fun knowledge(kind: String?, status: String?, cursor: String?): BrainPage<KnowledgeItem> = read(
        BRAIN + listOf("knowledge", "library"),
        "kind" to kind,
        "status" to status,
        "limit" to PAGE_LIMIT,
        "cursor" to cursor,
    )

    /** A task that was retired, by its id in the library. */
    suspend fun retiredTask(id: String): KnowledgeItem = read(BRAIN + listOf("knowledge", "library", id))

    suspend fun knowledgeNode(id: String): KnowledgeNode = read(BRAIN + listOf("knowledge", id))

    suspend fun knowledgeConnections(id: String, cursor: String?): BrainPage<KnowledgeConnection> =
        read(BRAIN + listOf("knowledge", id, "connections"), "cursor" to cursor)

    suspend fun knowledgeHistory(id: String): List<KnowledgeRevision> =
        read<BrainPage<KnowledgeRevision>>(BRAIN + listOf("knowledge", id, "history")).items

    suspend fun knowledgeStatus(): KnowledgeStatus = read(BRAIN + listOf("knowledge", "status"))

    /** The work waiting for one [tier] and [reason], and for [readiness] when it waits for more than its time. */
    suspend fun pendingWork(tier: String, reason: String, readiness: String?, cursor: String?): BrainPage<PendingWork> = read(
        BRAIN + listOf("knowledge", "pending-work"),
        "tier" to tier,
        "reason" to reason,
        "readiness" to readiness,
        "cursor" to cursor,
    )

    suspend fun knowledgeBatches(
        status: String,
        tier: String?,
        reason: String?,
        cursor: String?,
    ): BrainPage<KnowledgeBatch> = read(
        BRAIN + listOf("knowledge", "batches"),
        "status" to status,
        "tier" to tier,
        "reason" to reason,
        "limit" to PAGE_LIMIT,
        "cursor" to cursor,
    )

    suspend fun knowledgeBatch(id: String): KnowledgeBatch = read(BRAIN + listOf("knowledge", "batches", id))

    suspend fun knowledgeDecisions(cursor: String?): BrainPage<BrainDecision> =
        read(BRAIN + listOf("knowledge", "decisions"), "limit" to PAGE_LIMIT, "cursor" to cursor)

    suspend fun knowledgeDecision(id: String): BrainDecision = read(BRAIN + listOf("knowledge", "decisions", id))

    suspend fun brainBudget(): BrainBudget = brain("budget")

    suspend fun brainSpend(days: Int): List<SpendRow> =
        read<SpendReport>(listOf("admin", "cognition", "spend"), "days" to days.toString()).rows

    suspend fun brainCalibration(): CalibrationReport = read(listOf("admin", "cognition", "calibration"))

    /** What the agent has noted about how to work, as Markdown. */
    suspend fun brainNotes(): BrainNotes = brain("notes")

    suspend fun bootstrap(): BootstrapStatus = brain("bootstrap")

    /** With [cachedOnly] the last count is served as it is; without it the gateway counts again. */
    suspend fun bootstrapTimeline(cachedOnly: Boolean): BootstrapTimeline =
        read(BRAIN + listOf("bootstrap", "timeline"), "cached" to "1".takeIf { cachedOnly })

    /** Like [bootstrapTimeline], for the count of a gateway where [BootstrapStatus.countsBacklog]. */
    suspend fun bootstrapBacklog(cachedOnly: Boolean): BootstrapBacklog =
        read(BRAIN + listOf("bootstrap", "backlog"), "cached" to "1".takeIf { cachedOnly })

    /** Records the owner's decision to have their history read. */
    suspend fun startBootstrap() = http.postSegments(BRAIN + listOf("bootstrap", "start"))

    /** Pauses or resumes reading the history (`brain.bootstrap.enabled`). */
    suspend fun setBootstrapEnabled(enabled: Boolean) {
        http.patchJson<JsonObject, OkResponse>(
            "admin/config",
            buildJsonObject {
                putJsonObject("brain") { putJsonObject("bootstrap") { put("enabled", enabled) } }
            },
        )
    }

    suspend fun brainInterest(): BrainInterest = read(BRAIN + "interest", "limit" to "200")

    /** What the Brain would compare a suggestion about [text] with. */
    suspend fun interestLookup(text: String): InterestLookup =
        read(BRAIN + listOf("interest", "lookup"), "text" to text)

    // --- Watch engine ---

    suspend fun watchReport(): WatchReport = read(listOf("admin", "watch", "report"))

    suspend fun watches(): DebugWatches = read(listOf("admin", "watch", "watches"))

    suspend fun watch(id: String): DebugWatchDefinition =
        read<DebugWatchDetail>(listOf("admin", "watch", "watches", id)).watch

    suspend fun watchState(id: String): WatchState = read(listOf("admin", "watch", "watches", id, "state"))

    suspend fun watchHistory(id: String): List<WatchPath> =
        read<WatchHistory>(listOf("admin", "watch", "watches", id, "history"), "limit" to "50").paths

    suspend fun judgeExchanges(id: String): List<JudgeExchange> =
        read<JudgeExchanges>(listOf("admin", "watch", "watches", id, "judge-exchanges")).exchanges

    // --- Graph ---

    suspend fun documentGraph(documentId: String, depth: Int, fanout: Int): DocumentGraph = read(
        listOf("documents", documentId, "graph"),
        "depth" to depth.toString(),
        "fanoutCap" to fanout.toString(),
    )

    /** The documents captured from [url]; several can share one address. */
    suspend fun documentIdsForUrl(url: String): List<String> {
        val body = DebugJson.encodeToString(UrlLookup.serializer(), UrlLookup(listOf(url))).toRequestBody(JSON_MEDIA)
        val request = http.newRequest(http.urlForSegments(listOf("documents", "by-url"))).post(body).build()
        return decode<UrlMatches>(http.execute(request, readOnly = true)).matches.values.flatten().distinct()
    }

    @Serializable
    private data class UrlLookup(val urls: List<String>)

    @Serializable
    private data class UrlMatches(val matches: Map<String, List<String>> = emptyMap())

    private suspend inline fun <reified T> brain(name: String): T = read(BRAIN + name)

    private suspend inline fun <reified T> read(segments: List<String>, vararg query: Pair<String, String?>): T {
        val present = query.mapNotNull { (name, value) -> value?.let { name to it } }.toMap()
        val request = http.newRequest(http.urlForSegments(segments, present)).header("Cache-Control", "no-store")
        return decode(http.execute(request.get().build()))
    }

    private inline fun <reified T> decode(body: String): T = try {
        DebugJson.decodeFromString<T>(body)
    } catch (e: IllegalArgumentException) {
        throw GatewayException.Decoding("failed to decode ${T::class.simpleName}", e)
    }

    private companion object {
        val BRAIN = listOf("admin", "brain")
        const val PAGE_LIMIT = "50"
        const val CALENDAR_PAGE_LIMIT = 100
    }
}
