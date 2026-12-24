// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.BackgroundJob
import dev.omnesis.android.transport.dto.debug.ByPriority
import dev.omnesis.android.transport.dto.debug.GatewayMetrics
import dev.omnesis.android.transport.dto.debug.JobCadence
import dev.omnesis.android.transport.dto.debug.JobProgress
import dev.omnesis.android.transport.dto.debug.ProcessVitals
import dev.omnesis.android.transport.dto.debug.SchedulerMetrics
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

enum class ActivityTab { Jobs, Performance }

/**
 * One reading of the gateway's speed. The scheduler and the process report
 * separately, and either can be missing without hiding the rest.
 */
data class PerformanceReading(
    val metrics: GatewayMetrics,
    val scheduler: SchedulerMetrics?,
    val vitals: ProcessVitals?,
)

@HiltViewModel
class DebugActivityViewModel internal constructor(private val gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val _tab = MutableStateFlow(ActivityTab.Jobs)
    private val _window = MutableStateFlow(300)
    val tab: StateFlow<ActivityTab> = _tab.asStateFlow()
    val window: StateFlow<Int> = _window.asStateFlow()

    private val jobsLoader = DebugLoader { gateway.call { debug.backgroundJobs().jobs.sortedForAttention() } }
    private val performanceLoader = DebugLoader {
        val seconds = _window.value
        gateway.call {
            coroutineScope {
                val scheduler = async { orNull { debug.schedulerMetrics(seconds) } }
                val vitals = async { orNull { debug.processVitals(seconds) } }
                PerformanceReading(debug.metrics(seconds), scheduler.await(), vitals.await())
            }
        }
    }
    val jobs = jobsLoader.state
    val performance = performanceLoader.state

    fun select(tab: ActivityTab) {
        _tab.value = tab
    }

    fun setWindow(seconds: Int) {
        _window.value = seconds
    }

    /** Reads what the current tab shows. */
    suspend fun poll() = when (_tab.value) {
        ActivityTab.Jobs -> jobsLoader.load()
        ActivityTab.Performance -> performanceLoader.load()
    }

    fun refresh() {
        viewModelScope.launch { poll() }
    }

    private suspend fun <T> orNull(read: suspend () -> T): T? = try {
        read()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
}

/** Failing jobs first, then the ones at work, then by name. */
internal fun List<BackgroundJob>.sortedForAttention(): List<BackgroundJob> =
    sortedWith(compareBy({ jobRank(it) }, { it.displayName.lowercase() }))

private fun jobRank(job: BackgroundJob): Int = when {
    job.observation.lastError != null || job.observation.state == "erroring" -> 0
    job.observation.inFlight || job.observation.state == "running" -> 1
    job.observation.state == "disabled" -> 3
    else -> 2
}

private const val ACTIVITY_POLL_MS = 5_000L

@Composable
internal fun DebugActivityScreen(nav: DebugNav, vm: DebugActivityViewModel = hiltViewModel()) {
    val tab by vm.tab.collectAsStateWithLifecycle()
    val window by vm.window.collectAsStateWithLifecycle()
    val jobs by vm.jobs.collectAsStateWithLifecycle()
    val performance by vm.performance.collectAsStateWithLifecycle()
    PollWhileVisible(ACTIVITY_POLL_MS, key = tab to window) { vm.poll() }
    DebugActivityContent(tab, window, jobs, performance, nav, vm::select, vm::setWindow, vm::refresh)
}

@Composable
internal fun DebugActivityContent(
    tab: ActivityTab,
    window: Int,
    jobs: DebugLoad<List<BackgroundJob>>,
    performance: DebugLoad<PerformanceReading>,
    nav: DebugNav,
    onTab: (ActivityTab) -> Unit,
    onWindow: (Int) -> Unit,
    onRefresh: () -> Unit,
) {
    val title = stringResource(R.string.debug_activity)
    val tabs: LazyListScope.() -> Unit = {
        item {
            Choices(
                listOf(
                    ActivityTab.Jobs to stringResource(R.string.debug_jobs),
                    ActivityTab.Performance to stringResource(R.string.debug_performance),
                ),
                tab,
                onTab,
            )
        }
    }
    when (tab) {
        ActivityTab.Jobs -> DebugPage(title, jobs, "load the background jobs", nav, onRefresh, header = tabs) { list ->
            if (list.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_jobs)) }
            items(list.size, key = { list[it].id }) { JobCard(list[it]) }
        }
        ActivityTab.Performance -> DebugPage(
            title,
            performance,
            "load the performance figures",
            nav,
            onRefresh,
            header = {
                tabs()
                item {
                    Choices(
                        listOf(
                            60 to stringResource(R.string.debug_win_1m),
                            300 to stringResource(R.string.debug_win_5m),
                            900 to stringResource(R.string.debug_win_15m),
                            3600 to stringResource(R.string.debug_win_1h),
                        ),
                        window,
                        onWindow,
                    )
                }
            },
        ) { reading -> performance(reading) }
    }
}

// --- Jobs ---

@Composable
private fun JobCard(job: BackgroundJob) {
    val seen = job.observation
    DebugCard {
        CardTitle(job.displayName.ifBlank { job.id }) { JobStatePill(job) }
        if (job.description.isNotBlank()) Secondary(job.description, maxLines = 3)
        seen.lastError?.message?.takeIf { it.isNotBlank() }?.let { Notice(it, OmTheme.colors.danger) }
        seen.progress?.let { progressText(it) }?.let { Fact(stringResource(R.string.debug_progress), it) }
        Disclosure(stringResource(R.string.debug_details)) {
            Fact(stringResource(R.string.debug_cadence), cadenceText(job.cadence))
            Fact(stringResource(R.string.debug_last_tick), instantText(seen.lastTickAt))
            Fact(stringResource(R.string.debug_avg_ms), decimalText(seen.avgTickMs))
            Fact(stringResource(R.string.debug_p99_ms), decimalText(seen.p99TickMs))
            Fact(stringResource(R.string.debug_ticks_hour), numberText(seen.ticksLastHour))
            seen.progress?.processedSinceBoot?.let { Secondary(stringResource(R.string.debug_processed_n, numberText(it))) }
        }
    }
}

@Composable
private fun JobStatePill(job: BackgroundJob) {
    when {
        job.observation.lastError != null || job.observation.state == "erroring" ->
            TonePill(stringResource(R.string.debug_state_erroring), Tone.Bad)
        job.observation.inFlight || job.observation.state == "running" ->
            TonePill(stringResource(R.string.debug_state_running), Tone.Active)
        job.observation.state == "idle" -> TonePill(stringResource(R.string.debug_state_idle), Tone.Neutral)
        job.observation.state == "disabled" -> TonePill(stringResource(R.string.debug_state_disabled), Tone.Neutral)
        else -> TonePill(humanizeCode(job.observation.state).ifBlank { stringResource(R.string.debug_unknown) }, Tone.Neutral)
    }
}

@Composable
private fun cadenceText(cadence: JobCadence): String = when (cadence.mode) {
    "periodic" -> stringResource(R.string.debug_cadence_every, durationText((cadence.intervalMs ?: cadence.nominalIntervalMs)?.toDouble()))
    "drip" -> stringResource(R.string.debug_cadence_drip, durationText(cadence.activeMs?.toDouble()), durationText(cadence.idleMs?.toDouble()))
    "wake-driven" -> stringResource(R.string.debug_cadence_wake)
    "continuous" -> stringResource(R.string.debug_cadence_continuous)
    "on-demand" -> stringResource(R.string.debug_cadence_on_demand)
    else -> humanizeCode(cadence.mode)
}

@Composable
private fun progressText(progress: JobProgress): String? = when (progress.kind) {
    "queue" -> when (val left = progress.remaining) {
        null -> null
        0L -> stringResource(R.string.debug_caught_up)
        else -> listOfNotNull(
            stringResource(R.string.debug_backlog_n, numberText(left)),
            progress.oldestPendingMs?.let { stringResource(R.string.debug_oldest_n, durationText(it)) },
        ).joinToString(" · ")
    }
    "watermark" -> progress.lagDocs?.let {
        if (it == 0L) stringResource(R.string.debug_caught_up) else stringResource(R.string.debug_lag_n, numberText(it))
    }
    "scan" -> when {
        progress.lastSweepCompletedAt == null && progress.coverage == null -> stringResource(R.string.debug_first_sweep)
        else -> progress.coverage?.let { stringResource(R.string.debug_coverage_n, decimalText(it * 100, 0)) }
    }
    else -> null
}

// --- Performance ---

private const val SHOWN_ROUTES = 15
private const val SHOWN_TASKS = 15

/** Work waiting longer than this for a turn is worth the owner's attention. */
private const val STARVED_MS = 5_000.0

private val ByPriority.longest: Double get() = maxOf(user, realtime, background)
private val ByPriority.sum: Double get() = user + realtime + background

private fun LazyListScope.performance(reading: PerformanceReading) {
    if (reading.scheduler == null || reading.vitals == null) {
        item { Notice(stringResource(R.string.debug_partial_metrics), OmTheme.colors.warning) }
    }
    reading.vitals?.let { vitals -> item { VitalsCard(vitals) } }
    item { WriterQueueCard(reading.metrics) }
    reading.scheduler?.let { scheduler(it) }
    item { SectionTitle(stringResource(R.string.debug_routes)) }
    val routes = reading.metrics.routes.sortedByDescending { it.totalP95 }.take(SHOWN_ROUTES)
    if (routes.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_requests)) }
    items(routes.size) { index ->
        val route = routes[index]
        DebugCard {
            CardTitle(route.route) {
                if (route.errorCount > 0) TonePill("${stringResource(R.string.debug_error)} ${numberText(route.errorCount)}", Tone.Bad)
            }
            Secondary("${route.callerKind} · ×${numberText(route.count)}")
            Figures("P50" to durationText(route.totalP50), "P95" to durationText(route.totalP95), "P99" to durationText(route.totalP99))
        }
    }
}

@Composable
private fun VitalsCard(vitals: ProcessVitals) {
    DebugCard {
        CardTitle(stringResource(R.string.debug_process_health))
        Figures(
            stringResource(R.string.debug_event_loop) to durationText(vitals.eventLoop.current?.p99Ms),
            stringResource(R.string.debug_cpu) to percentText(vitals.cpu.current?.totalPct?.div(100)),
        )
        Bars(vitals.eventLoop.samples.map { it.p99Ms }.downsample(), Modifier.height(40.dp))
        vitals.memory.current?.let {
            Fact(stringResource(R.string.debug_rss), bytesText(it.rssBytes))
            Fact(stringResource(R.string.debug_heap), "${bytesText(it.heapUsedBytes)} / ${bytesText(it.heapTotalBytes)}")
        }
        Fact(stringResource(R.string.debug_gc_pauses), "${numberText(vitals.gc.windowCount)} · ${durationText(vitals.gc.windowTotalMs)}")
    }
}

@Composable
private fun WriterQueueCard(metrics: GatewayMetrics) {
    val queue = metrics.writerQueue
    DebugCard {
        CardTitle(stringResource(R.string.debug_writer_queue))
        Figures(
            stringResource(R.string.debug_depth_now) to decimalText(queue.currentDepth, 0),
            stringResource(R.string.debug_depth_peak) to decimalText(queue.peakDepth, 0),
            stringResource(R.string.debug_depth_mean) to decimalText(queue.meanDepth),
        )
        Bars(queue.samples.map { it.depth }.downsample(), Modifier.height(40.dp))
    }
}

private fun LazyListScope.scheduler(scheduler: SchedulerMetrics) {
    item {
        val sla = scheduler.userSla
        DebugCard {
            CardTitle(stringResource(R.string.debug_user_sla))
            Secondary(stringResource(R.string.debug_budget_ms, decimalText(sla.budgetMs, 0)))
            Figures("P50" to durationText(sla.p50), "P95" to durationText(sla.p95), "P99" to durationText(sla.p99))
            Fact(
                stringResource(R.string.debug_violations),
                "${numberText(sla.violations)} / ${numberText(sla.count)}",
                color = if (sla.violations > 0) OmTheme.colors.danger else OmTheme.colors.textPrimary,
            )
        }
    }
    item {
        DebugCard {
            CardTitle(stringResource(R.string.debug_runners))
            scheduler.perRunner.forEach { runner ->
                val longest = runner.queueAgeMaxByPriority.longest
                Fact(
                    runner.runner,
                    listOf(
                        percentText(runner.utilization),
                        "${stringResource(R.string.debug_in_flight)} ${decimalText(runner.inFlight, 0)}",
                        stringResource(R.string.debug_backlog_n, decimalText(runner.queueDepthByPriority.sum, 0)),
                    ).joinToString(" · "),
                )
                if (longest > STARVED_MS) Secondary("${stringResource(R.string.debug_starved)} · ${durationText(longest)}", color = OmTheme.colors.warning)
            }
        }
    }
    val tasks = scheduler.perTask.sortedByDescending { it.p99 }.take(SHOWN_TASKS)
    if (tasks.isNotEmpty()) {
        item {
            DebugCard {
                Disclosure(stringResource(R.string.debug_top_tasks)) {
                    tasks.forEach { Fact(it.name, "${durationText(it.p99)} · ×${numberText(it.count)}") }
                }
            }
        }
    }
}

/** At most [buckets] bars, each the highest of the samples it stands for, so a spike is never lost. */
internal fun List<Double>.downsample(buckets: Int = 60): List<Double> =
    if (size <= buckets) this else chunked((size + buckets - 1) / buckets) { it.max() }
