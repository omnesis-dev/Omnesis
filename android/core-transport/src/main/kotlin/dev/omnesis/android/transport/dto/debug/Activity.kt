// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto.debug

import kotlinx.serialization.Serializable

// What the gateway process is doing: its background jobs, and how fast it answers.

@Serializable
data class JobCadence(
    val mode: String = "",
    val intervalMs: Long? = null,
    val activeMs: Long? = null,
    val idleMs: Long? = null,
    val nominalIntervalMs: Long? = null,
)

/** How far a job has got. Which fields are set depends on [kind]: a queue, a watermark or a scan. */
@Serializable
data class JobProgress(
    val kind: String = "",
    val remaining: Long? = null,
    val processedSinceBoot: Long? = null,
    val oldestPendingMs: Double? = null,
    val pendingSlaMs: Double? = null,
    val lagDocs: Long? = null,
    /** A fraction from 0 to 1. */
    val coverage: Double? = null,
    val lastSweepCompletedAt: WireInstant? = null,
)

@Serializable
data class JobError(val message: String = "")

@Serializable
data class JobObservation(
    val state: String = "",
    val inFlight: Boolean = false,
    val lastTickAt: WireInstant? = null,
    val avgTickMs: Double? = null,
    val p99TickMs: Double? = null,
    val ticksLastHour: Long? = null,
    val lastError: JobError? = null,
    val progress: JobProgress? = null,
)

@Serializable
data class BackgroundJob(
    val id: String,
    val displayName: String = "",
    val description: String = "",
    val category: String = "",
    val cadence: JobCadence = JobCadence(),
    val observation: JobObservation = JobObservation(),
)

@Serializable
data class BackgroundJobs(val generatedAt: WireInstant? = null, val jobs: List<BackgroundJob> = emptyList())

@Serializable
data class RouteMetrics(
    val route: String = "",
    val callerKind: String = "",
    val count: Long = 0,
    val totalP50: Double = 0.0,
    val totalP95: Double = 0.0,
    val totalP99: Double = 0.0,
    val errorCount: Long = 0,
)

@Serializable
data class QueueSample(val ts: Long = 0, val depth: Double = 0.0)

@Serializable
data class WriterQueueMetrics(
    val currentDepth: Double = 0.0,
    val peakDepth: Double = 0.0,
    val meanDepth: Double = 0.0,
    val samples: List<QueueSample> = emptyList(),
)

@Serializable
data class GatewayMetrics(
    val routes: List<RouteMetrics> = emptyList(),
    val writerQueue: WriterQueueMetrics = WriterQueueMetrics(),
)

@Serializable
data class UserSla(
    val p50: Double = 0.0,
    val p95: Double = 0.0,
    val p99: Double = 0.0,
    val violations: Long = 0,
    val count: Long = 0,
    val budgetMs: Double = 0.0,
)

@Serializable
data class ByPriority(val user: Double = 0.0, val realtime: Double = 0.0, val background: Double = 0.0)

@Serializable
data class RunnerMetrics(
    val runner: String = "",
    val utilization: Double = 0.0,
    val inFlight: Double = 0.0,
    val queueDepthByPriority: ByPriority = ByPriority(),
    val queueAgeMaxByPriority: ByPriority = ByPriority(),
)

@Serializable
data class TaskMetrics(
    val name: String = "",
    val runner: String = "",
    val count: Long = 0,
    val p50: Double = 0.0,
    val p99: Double = 0.0,
    val errorCount: Long = 0,
)

@Serializable
data class SchedulerMetrics(
    val userSla: UserSla = UserSla(),
    val perRunner: List<RunnerMetrics> = emptyList(),
    val perTask: List<TaskMetrics> = emptyList(),
)

@Serializable
data class EventLoopSample(val p99Ms: Double = 0.0)

@Serializable
data class CpuSample(val totalPct: Double = 0.0)

@Serializable
data class MemorySample(val rssBytes: Long = 0, val heapUsedBytes: Long = 0, val heapTotalBytes: Long = 0)

@Serializable
data class EventLoopVitals(val current: EventLoopSample? = null, val samples: List<EventLoopSample> = emptyList())

@Serializable
data class CpuVitals(val current: CpuSample? = null, val samples: List<CpuSample> = emptyList())

@Serializable
data class MemoryVitals(val current: MemorySample? = null, val samples: List<MemorySample> = emptyList())

@Serializable
data class GcVitals(val windowCount: Long = 0, val windowTotalMs: Double = 0.0)

@Serializable
data class ProcessVitals(
    val eventLoop: EventLoopVitals = EventLoopVitals(),
    val cpu: CpuVitals = CpuVitals(),
    val memory: MemoryVitals = MemoryVitals(),
    val gc: GcVitals = GcVitals(),
)
