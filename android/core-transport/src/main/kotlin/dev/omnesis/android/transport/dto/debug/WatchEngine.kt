// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto.debug

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

// The Watch engine's own account of itself: its health, what one watch holds, and what it did.

@Serializable
data class WatchStopped(val total: Int = 0)

@Serializable
data class WatchLiveness(val lastEvaluatedAt: WireInstant? = null, val stalled: Boolean = false)

@Serializable
data class WatchEngineHealth(
    val active: Int = 0,
    val paused: Int = 0,
    val stopped: WatchStopped = WatchStopped(),
    val liveness: WatchLiveness = WatchLiveness(),
    /** Why the engine needs attention, in the gateway's words. */
    val alarm: JsonElement? = null,
)

@Serializable
data class WatchModelReadiness(
    val loadable: Boolean = false,
    val reason: String? = null,
    val calls: Long = 0,
    val deferrals: Long = 0,
    val errors: Long = 0,
)

@Serializable
data class WatchCompiles(val running: Int = 0, val accepting: Boolean = true)

@Serializable
data class WatchDeliveries(val attempted: Int = 0, val dailyCap: Int? = null)

@Serializable
data class WatchEvaluation(val samples: Long = 0, val p50Ms: Double = 0.0, val p95Ms: Double = 0.0)

@Serializable
data class WatchReport(
    val journalHead: Long = 0,
    val journalEvents: Long = 0,
    val health: WatchEngineHealth = WatchEngineHealth(),
    val judge: WatchModelReadiness = WatchModelReadiness(),
    val decision: WatchModelReadiness = WatchModelReadiness(),
    val compiles: WatchCompiles = WatchCompiles(),
    val delivery: WatchDeliveries = WatchDeliveries(),
    val evaluation: WatchEvaluation = WatchEvaluation(),
)

@Serializable
data class WatchLiveCursor(val cursorSeq: Long? = null)

@Serializable
data class DebugWatch(
    val id: String,
    val name: String = "",
    val label: String? = null,
    val request: String? = null,
    val status: String = "",
    val note: String? = null,
    val firings: Int = 0,
    val live: WatchLiveCursor? = null,
)

@Serializable
data class DebugWatches(val watches: List<DebugWatch> = emptyList(), val journalHead: Long = 0)

/** A watch with its definition. The DSL is read structurally: nodes, their types and their inputs. */
@Serializable
data class DebugWatchDetail(val watch: DebugWatchDefinition)

@Serializable
data class DebugWatchDefinition(
    val id: String,
    val name: String = "",
    val label: String? = null,
    val request: String? = null,
    val status: String = "",
    val note: String? = null,
    val dsl: JsonElement? = null,
)

@Serializable
data class WatchCell(
    val keyHash: String = "",
    val instance: Int = 0,
    val keyLabel: String = "",
    val state: String = "",
    val armedAt: WireInstant? = null,
    val deadlineAt: WireInstant? = null,
    val lastFiredAt: WireInstant? = null,
)

@Serializable
data class WatchStateNode(val id: String = "", val type: String = "", val instances: List<WatchCell> = emptyList())

@Serializable
data class WatchTimer(
    val nodeId: String = "",
    val keyLabel: String = "",
    val kind: String = "",
    val dueAt: WireInstant? = null,
    val overdue: Boolean = false,
)

@Serializable
data class WatchParked(
    val nodeId: String = "",
    val docId: String = "",
    val seq: Long = 0,
    val at: WireInstant? = null,
    val failure: String? = null,
)

@Serializable
data class WatchAsOf(val at: WireInstant? = null, val seq: Long? = null, val journalHead: Long = 0)

@Serializable
data class WatchState(
    val asOf: WatchAsOf = WatchAsOf(),
    val nodes: List<WatchStateNode> = emptyList(),
    val timers: List<WatchTimer> = emptyList(),
    val parked: List<WatchParked> = emptyList(),
)

@Serializable
data class WatchPathStep(
    val nodeId: String = "",
    val key: String = "",
    val verdict: String = "",
    val detail: String? = null,
    val failure: String? = null,
)

@Serializable
data class WatchDocument(val id: String = "", val title: String? = null)

@Serializable
data class WatchFiringDelivery(
    val kind: String = "",
    val delivered: Boolean = false,
    val error: String? = null,
)

@Serializable
data class WatchPathFiring(
    val nodeId: String = "",
    val firedAt: WireInstant? = null,
    val forced: Boolean = false,
    val documents: List<WatchDocument> = emptyList(),
    val delivery: WatchFiringDelivery? = null,
)

/** One event of the journal, and what each step of the watch made of it. */
@Serializable
data class WatchPath(
    val seq: Long = 0,
    val at: WireInstant? = null,
    val timer: Boolean = false,
    val forced: Boolean = false,
    val outcome: String = "",
    val nodes: List<WatchPathStep> = emptyList(),
    val firings: List<WatchPathFiring> = emptyList(),
)

@Serializable
data class WatchHistory(val paths: List<WatchPath> = emptyList())

@Serializable
data class JudgeExchange(
    val nodeId: String = "",
    val key: String = "",
    val subject: String = "",
    val verdict: String = "",
    val prompt: String = "",
    val reply: String = "",
    val ms: Double = 0.0,
    val at: WireInstant? = null,
)

@Serializable
data class JudgeExchanges(val exchanges: List<JudgeExchange> = emptyList())
