// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.DebugWatch
import dev.omnesis.android.transport.dto.debug.DebugWatchDefinition
import dev.omnesis.android.transport.dto.debug.DebugWatches
import dev.omnesis.android.transport.dto.debug.JudgeExchange
import dev.omnesis.android.transport.dto.debug.WatchModelReadiness
import dev.omnesis.android.transport.dto.debug.WatchPath
import dev.omnesis.android.transport.dto.debug.WatchReport
import dev.omnesis.android.transport.dto.debug.WatchState
import javax.inject.Inject
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** One step of a watch, and the steps it takes its signal from. */
data class WatchStep(val id: String, val type: String, val inputs: List<String>, val definition: JsonObject)

/** The steps a watch's definition declares, in its order. Empty for a definition of another shape. */
internal fun watchSteps(dsl: JsonElement?): List<WatchStep> {
    val watch = (dsl as? JsonObject)?.get("watch") as? JsonObject
    return (watch?.get("nodes") as? JsonArray).orEmpty().mapNotNull { element ->
        val node = element as? JsonObject ?: return@mapNotNull null
        val id = node.text("id") ?: return@mapNotNull null
        WatchStep(id, node.text("type").orEmpty(), (node["inputs"] as? JsonObject)?.keys?.toList().orEmpty(), node)
    }
}

/** How many journal events this watch has yet to read. */
internal fun DebugWatch.behind(journalHead: Long): Long =
    live?.cursorSeq?.let { (journalHead - it).coerceAtLeast(0) } ?: 0

private const val WATCH_POLL_MS = 5_000L

// --- The engine and its watches ---

@HiltViewModel
class DebugWatchesViewModel internal constructor(gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val reportLoader = DebugLoader { gateway.call { debug.watchReport() } }
    private val watchesLoader = DebugLoader { gateway.call { debug.watches() } }
    val report = reportLoader.state
    val watches = watchesLoader.state

    suspend fun poll() = coroutineScope {
        launch { reportLoader.load() }
        launch { watchesLoader.load() }
        Unit
    }

    fun refresh() {
        viewModelScope.launch { poll() }
    }
}

@Composable
internal fun DebugWatchesScreen(nav: DebugNav, vm: DebugWatchesViewModel = hiltViewModel()) {
    val report by vm.report.collectAsStateWithLifecycle()
    val watches by vm.watches.collectAsStateWithLifecycle()
    PollWhileVisible(WATCH_POLL_MS) { vm.poll() }
    DebugWatchesContent(report, watches, nav, vm::refresh)
}

@Composable
internal fun DebugWatchesContent(
    report: DebugLoad<WatchReport>,
    watches: DebugLoad<DebugWatches>,
    nav: DebugNav,
    onRefresh: () -> Unit,
) {
    DebugPage(stringResource(R.string.debug_watches), watches, "load the watches", nav, onRefresh, header = {
        report.value?.let { engine(it, stale = report.stale) }
        item { SectionTitle(stringResource(R.string.debug_watches)) }
    }) { list ->
        if (list.watches.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_watches)) }
        items(list.watches.size, key = { list.watches[it].id }) { index ->
            val watch = list.watches[index]
            DebugCard(onClick = { nav.open(debugWatchRoute(watch.id)) }) {
                CardTitle(watch.label?.takeIf { it.isNotBlank() } ?: watch.name.ifBlank { watch.id }, chevron = true) { WatchStatusPill(watch.status) }
                watch.note?.takeIf { it.isNotBlank() }?.let { Secondary(it, maxLines = 2, color = OmTheme.colors.warning) }
                Secondary(stringResource(R.string.debug_firings_n, numberText(watch.firings)))
                val behind = watch.behind(list.journalHead)
                if (behind > 0) Secondary(stringResource(R.string.debug_behind_n, numberText(behind)))
            }
        }
    }
}

private fun LazyListScope.engine(report: WatchReport, stale: Boolean) {
    if (stale) item { Notice(stringResource(R.string.debug_stale), OmTheme.colors.warning) }
    item {
        val health = report.health
        DebugCard {
            CardTitle(stringResource(R.string.debug_engine))
            if (health.liveness.stalled || health.alarm != null) {
                Notice(
                    alarmText(health.alarm) ?: stringResource(R.string.debug_engine_stalled),
                    OmTheme.colors.danger,
                )
            } else {
                Secondary(stringResource(R.string.debug_engine_healthy))
            }
            Figures(
                stringResource(R.string.debug_active) to numberText(health.active),
                stringResource(R.string.debug_paused) to numberText(health.paused),
                stringResource(R.string.debug_stopped) to numberText(health.stopped.total),
            )
            Disclosure(stringResource(R.string.debug_details)) {
                Fact(stringResource(R.string.debug_last_evaluated), instantText(health.liveness.lastEvaluatedAt))
                Fact(stringResource(R.string.debug_eval_p50), durationText(report.evaluation.p50Ms))
                Fact(stringResource(R.string.debug_eval_p95), durationText(report.evaluation.p95Ms))
                Fact(stringResource(R.string.debug_journal_head), numberText(report.journalHead))
                Fact(stringResource(R.string.debug_journal_events), numberText(report.journalEvents))
                Fact(stringResource(R.string.debug_compiles), numberText(report.compiles.running))
                Fact(stringResource(R.string.debug_judge_calls), numberText(report.judge.calls))
                Fact(
                    stringResource(R.string.debug_deliveries),
                    report.delivery.dailyCap?.let { stringResource(R.string.debug_of_limit, numberText(report.delivery.attempted), numberText(it)) }
                        ?: numberText(report.delivery.attempted),
                )
                ReadinessFact(stringResource(R.string.debug_judge), report.judge)
                ReadinessFact(stringResource(R.string.debug_decision_model), report.decision)
            }
        }
    }
}

/** The gateway's own words for what is wrong, when it gave any. */
private fun alarmText(alarm: JsonElement?): String? =
    (alarm as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }

@Composable
private fun ReadinessFact(label: String, model: WatchModelReadiness) {
    Fact(label, stringResource(if (model.loadable) R.string.debug_available else R.string.debug_unavailable))
    model.reason?.takeIf { !model.loadable && it.isNotBlank() }?.let { Secondary(it) }
}

@Composable
private fun WatchStatusPill(status: String) = when (status) {
    "active" -> TonePill(stringResource(R.string.debug_active), Tone.Good)
    "paused" -> TonePill(stringResource(R.string.debug_paused), Tone.Neutral)
    "stopped", "retired" -> TonePill(stringResource(R.string.debug_stopped), Tone.Bad)
    else -> TonePill(humanizeCode(status), Tone.Neutral)
}

// --- One watch ---

@HiltViewModel
class DebugWatchViewModel internal constructor(gateway: DebugGateway, id: String) : ViewModel() {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())

    private val watchLoader = DebugLoader { gateway.call { debug.watch(id) } }
    private val stateLoader = DebugLoader { gateway.call { debug.watchState(id) } }
    private val historyLoader = DebugLoader { gateway.call { debug.watchHistory(id) } }
    private val judgeLoader = DebugLoader { gateway.call { debug.judgeExchanges(id) } }
    val watch = watchLoader.state
    val live = stateLoader.state
    val history = historyLoader.state
    val judge = judgeLoader.state

    suspend fun poll() = coroutineScope {
        launch { watchLoader.load() }
        launch { stateLoader.load() }
        launch { historyLoader.load() }
        launch { judgeLoader.load() }
        Unit
    }

    fun refresh() {
        viewModelScope.launch { poll() }
    }
}

@Composable
internal fun DebugWatchScreen(nav: DebugNav, vm: DebugWatchViewModel = hiltViewModel()) {
    val watch by vm.watch.collectAsStateWithLifecycle()
    val live by vm.live.collectAsStateWithLifecycle()
    val history by vm.history.collectAsStateWithLifecycle()
    val judge by vm.judge.collectAsStateWithLifecycle()
    PollWhileVisible(WATCH_POLL_MS) { vm.poll() }
    DebugWatchContent(watch, live, history, judge, nav, vm::refresh)
}

@Composable
internal fun DebugWatchContent(
    watch: DebugLoad<DebugWatchDefinition>,
    live: DebugLoad<WatchState>,
    history: DebugLoad<List<WatchPath>>,
    judge: DebugLoad<List<JudgeExchange>>,
    nav: DebugNav,
    onRefresh: () -> Unit,
) {
    val title = watch.value?.let { it.label?.takeIf(String::isNotBlank) ?: it.name } ?: stringResource(R.string.debug_watches)
    if (watch.unsupported) {
        // The list came from the same gateway, so a missing watch was deleted, not unsupported.
        DebugPage(title, DebugLoad(Unit), "load this watch", nav, onRefresh) { item { EmptyNote(stringResource(R.string.debug_watch_gone)) } }
        return
    }
    DebugPage(title, watch, "load this watch", nav, onRefresh) { definition ->
        item {
            DebugCard {
                CardTitle(definition.label?.takeIf { it.isNotBlank() } ?: definition.name) { WatchStatusPill(definition.status) }
                definition.note?.takeIf { it.isNotBlank() }?.let { Notice(it, OmTheme.colors.warning) }
                definition.request?.takeIf { it.isNotBlank() }?.let {
                    Secondary(stringResource(R.string.debug_request))
                    Body(it)
                }
            }
        }
        val steps = watchSteps(definition.dsl)
        if (steps.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_steps)) }
            items(steps.size) { StepCard(steps[it]) }
        }
        item { SectionTitle(stringResource(R.string.debug_live_state)) }
        loaded(live, "load what this watch holds", nav, onRefresh) { liveState(it, nav) }
        item { SectionTitle(stringResource(R.string.debug_what_it_did)) }
        loaded(history, "load what this watch did", nav, onRefresh) { paths ->
            if (paths.isEmpty()) item { EmptyNote(stringResource(R.string.debug_did_nothing)) }
            items(paths.size) { PathCard(paths[it], nav) }
        }
        val exchanges = judge.value.orEmpty()
        if (exchanges.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_judge_questions)) }
            items(exchanges.size) { JudgeCard(exchanges[it]) }
        }
        definition.dsl?.let { item { DebugCard { Disclosure(stringResource(R.string.debug_raw)) { CodeBlock(it.pretty()) } } } }
    }
}

@Composable
private fun StepCard(step: WatchStep) {
    DebugCard {
        CardTitle(step.id) { TonePill(step.type, Tone.Neutral) }
        if (step.inputs.isNotEmpty()) Fact(stringResource(R.string.debug_inputs), step.inputs.joinToString(", "))
        Disclosure(stringResource(R.string.debug_details)) { CodeBlock(step.definition.pretty()) }
    }
}

private fun LazyListScope.liveState(state: WatchState, nav: DebugNav) {
    val held = state.nodes.filter { it.instances.isNotEmpty() }
    if (held.isEmpty() && state.timers.isEmpty() && state.parked.isEmpty()) {
        item { EmptyNote(stringResource(R.string.debug_live_empty)) }
    }
    items(held.size) { index ->
        val node = held[index]
        DebugCard {
            CardTitle(node.id) { TonePill(node.type, Tone.Neutral) }
            node.instances.forEach { cell ->
                Fact(cell.keyLabel.ifBlank { "#${cell.instance}" }, humanizeCode(cell.state))
                cell.deadlineAt?.let { Fact(stringResource(R.string.debug_due), instantText(it)) }
                cell.lastFiredAt?.let { Fact(stringResource(R.string.debug_fired), instantText(it)) }
            }
        }
    }
    if (state.timers.isNotEmpty()) {
        item {
            DebugCard {
                CardTitle(stringResource(R.string.debug_due))
                state.timers.forEach { timer ->
                    Fact(
                        listOf(timer.nodeId, timer.keyLabel).filter { it.isNotBlank() }.joinToString(" · "),
                        instantText(timer.dueAt),
                        color = if (timer.overdue) OmTheme.colors.warning else OmTheme.colors.textPrimary,
                    )
                }
            }
        }
    }
    items(state.parked.size) { index ->
        val parked = state.parked[index]
        DebugCard {
            CardTitle(parked.nodeId)
            parked.failure?.let { Notice(it, OmTheme.colors.warning) }
            Secondary("${stringResource(R.string.debug_event_n, numberText(parked.seq))} · ${instantText(parked.at)}")
            if (parked.docId.isNotBlank()) {
                InlineButton(stringResource(R.string.debug_open_document)) { nav.openDocument(parked.docId) }
            }
        }
    }
}

@Composable
private fun PathCard(path: WatchPath, nav: DebugNav) {
    DebugCard {
        CardTitle(stringResource(R.string.debug_event_n, numberText(path.seq)).replaceFirstChar { it.uppercase() }) {
            if (path.firings.isNotEmpty()) TonePill(stringResource(R.string.debug_fired), Tone.Active)
            else TonePill(humanizeCode(path.outcome), Tone.Neutral)
        }
        Secondary(instantText(path.at))
        path.firings.forEach { firing ->
            firing.documents.forEach { document ->
                Fact(stringResource(R.string.debug_record), document.title?.takeIf { it.isNotBlank() } ?: document.id) { nav.openDocument(document.id) }
            }
            firing.delivery?.error?.takeIf { it.isNotBlank() }?.let { Notice(it, OmTheme.colors.danger) }
        }
        if (path.nodes.isNotEmpty()) {
            Disclosure(stringResource(R.string.debug_steps)) {
                path.nodes.forEach { step ->
                    Fact(step.nodeId, humanizeCode(step.verdict))
                    (step.failure ?: step.detail)?.takeIf { it.isNotBlank() }?.let { Secondary(it) }
                }
            }
        }
    }
}

@Composable
private fun JudgeCard(exchange: JudgeExchange) {
    DebugCard {
        CardTitle(exchange.subject.ifBlank { exchange.nodeId }) { TonePill(humanizeCode(exchange.verdict), Tone.Neutral) }
        Secondary("${instantText(exchange.at)} · ${durationText(exchange.ms)}")
        Disclosure(stringResource(R.string.debug_judged_input)) { CodeBlock(exchange.prompt) }
        Disclosure(stringResource(R.string.debug_judged_output)) { CodeBlock(exchange.reply) }
    }
}
