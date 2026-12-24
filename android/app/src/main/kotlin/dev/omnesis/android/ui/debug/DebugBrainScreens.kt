// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.BrainDecision
import dev.omnesis.android.transport.dto.debug.BrainPulse
import dev.omnesis.android.transport.dto.debug.BrainRun
import dev.omnesis.android.transport.dto.debug.BrainRunDetail
import dev.omnesis.android.transport.dto.debug.BrainRunKind
import dev.omnesis.android.transport.dto.debug.BrainTranscript
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The parts of the Brain's own area, in the order its overview lists them. */
enum class BrainSection(val route: String, val title: Int) {
    Runs("runs", R.string.debug_runs),
    Knowledge("knowledge", R.string.debug_knowledge),
    Observations("observations", R.string.debug_observations),
    Maintenance("maintenance", R.string.debug_maintenance),
    Decisions("decisions", R.string.debug_decisions),
    History("history", R.string.debug_history_read),
    Spend("spend", R.string.debug_spend),
    Interest("interest", R.string.debug_interest),
    Calibration("calibration", R.string.debug_calibration),
    Notes("notes", R.string.debug_behavioral_notes),
}

/** What the gateway calls each kind of run. Empty until known, or when it does not name them. */
private fun DebugGateway.runKinds(scope: CoroutineScope): StateFlow<List<BrainRunKind>> {
    val kinds = MutableStateFlow<List<BrainRunKind>>(emptyList())
    scope.launch {
        try {
            kinds.value = call { debug.brainRunKinds() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Runs are shown all the same, under the words of their kind.
        }
    }
    return kinds.asStateFlow()
}

// --- Overview ---

@HiltViewModel
class BrainOverviewViewModel internal constructor(gateway: DebugGateway) :
    DebugValueViewModel<BrainPulse>({ gateway.call { debug.brainPulse() } }) {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    val kinds = gateway.runKinds(viewModelScope)
}

private const val PULSE_POLL_MS = 15_000L

@Composable
internal fun BrainOverviewScreen(nav: DebugNav, vm: BrainOverviewViewModel = hiltViewModel()) {
    val pulse by vm.state.collectAsStateWithLifecycle()
    val kinds by vm.kinds.collectAsStateWithLifecycle()
    PollWhileVisible(PULSE_POLL_MS) { vm.poll() }
    BrainOverviewContent(pulse, kinds, nav, vm::refresh)
}

@Composable
internal fun BrainOverviewContent(pulse: DebugLoad<BrainPulse>, kinds: List<BrainRunKind>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_brain), pulse, "load the Brain", nav, onRefresh) { value ->
        val counts = value.counts
        item {
            DebugCard {
                Figures(
                    stringResource(R.string.debug_queued) to numberText(counts.queuedRuns),
                    stringResource(R.string.debug_failed_24h) to numberText(counts.failedRuns24h),
                    warn = if (counts.failedRuns24h > 0) setOf(1) else emptySet(),
                )
                Figures(
                    stringResource(R.string.debug_open_loops) to numberText(counts.openLoops),
                    stringResource(R.string.debug_open_observations) to numberText(counts.openObservations),
                )
            }
        }
        item {
            OmnesisCard(Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
                BrainSection.entries.forEach { section ->
                    Link(stringResource(section.title)) { nav.open(brainRoute(section)) }
                }
            }
        }
        if (value.runningRuns.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_running)) }
            items(value.runningRuns.size) { RunCard(value.runningRuns[it], kinds, nav) }
        }
        item { SectionTitle(stringResource(R.string.debug_recent_runs)) }
        if (value.recentSettledRuns.isEmpty()) item { EmptyNote(stringResource(R.string.debug_nothing)) }
        items(value.recentSettledRuns.size) { RunCard(value.recentSettledRuns[it], kinds, nav) }
        if (value.upcomingRuns.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_scheduled)) }
            items(value.upcomingRuns.size) { RunCard(value.upcomingRuns[it], kinds, nav) }
        }
    }
}

// --- Runs ---

@HiltViewModel
class BrainRunsViewModel internal constructor(private val gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val _kind = MutableStateFlow<String?>(null)
    private val _status = MutableStateFlow<String?>(null)
    val kind: StateFlow<String?> = _kind.asStateFlow()
    val status: StateFlow<String?> = _status.asStateFlow()

    val kinds = gateway.runKinds(viewModelScope)

    private val pager = DebugPager(viewModelScope, BrainRun::id) { cursor ->
        gateway.call { debug.brainRuns(_kind.value, _status.value, cursor) }
    }
    val runs = pager.state

    init {
        pager.reload()
    }

    fun setKind(kind: String?) {
        _kind.value = kind
        pager.reload(clear = true)
    }

    fun setStatus(status: String?) {
        _status.value = status
        pager.reload(clear = true)
    }

    fun refresh() = pager.reload()

    fun more() = pager.loadMore()
}

@Composable
internal fun BrainRunsScreen(nav: DebugNav, vm: BrainRunsViewModel = hiltViewModel()) {
    val runs by vm.runs.collectAsStateWithLifecycle()
    val kinds by vm.kinds.collectAsStateWithLifecycle()
    val kind by vm.kind.collectAsStateWithLifecycle()
    val status by vm.status.collectAsStateWithLifecycle()
    BrainRunsContent(runs, kinds, kind, status, nav, vm::setKind, vm::setStatus, vm::refresh, vm::more)
}

@Composable
internal fun BrainRunsContent(
    runs: DebugList<BrainRun>,
    kinds: List<BrainRunKind>,
    kind: String?,
    status: String?,
    nav: DebugNav,
    onKind: (String?) -> Unit,
    onStatus: (String?) -> Unit,
    onRefresh: () -> Unit,
    onMore: () -> Unit,
) {
    DebugListPage(
        stringResource(R.string.debug_runs),
        runs,
        "load the runs",
        nav,
        onRefresh,
        onMore,
        key = BrainRun::id,
        header = {
            if (kinds.isNotEmpty()) {
                item {
                    Choices(
                        listOf<Pair<String?, String>>(null to stringResource(R.string.debug_all_kinds)) +
                            kinds.map { it.kind to it.label.ifBlank { humanizeCode(it.kind) } },
                        kind,
                        onKind,
                    )
                }
            }
            item {
                Choices(
                    listOf(
                        null to stringResource(R.string.debug_all_statuses),
                        "pending" to stringResource(R.string.debug_queued),
                        "completed" to stringResource(R.string.debug_completed),
                        "failed" to stringResource(R.string.debug_failed),
                    ),
                    status,
                    onStatus,
                )
            }
        },
    ) { RunCard(it, kinds, nav) }
}

@Composable
private fun RunCard(run: BrainRun, kinds: List<BrainRunKind>, nav: DebugNav) {
    DebugCard(onClick = { nav.open(brainRoute(BrainSection.Runs, run.id)) }) {
        CardTitle(kindLabel(run, kinds), chevron = true) { RunPill(run) }
        run.trigger?.type?.takeIf { it.isNotBlank() }?.let { Secondary(humanizeCode(it)) }
        Secondary(instantText(run.completedAt ?: run.lastAttemptAt ?: run.nextAttemptAt ?: run.fireAt ?: run.enqueuedAt))
        run.lastError?.takeIf { it.isNotBlank() }?.let { Secondary(it, maxLines = 2, color = OmTheme.colors.danger) }
    }
}

private fun kindLabel(run: BrainRun, kinds: List<BrainRunKind>): String =
    kinds.firstOrNull { it.kind == run.kind }?.label?.takeIf { it.isNotBlank() } ?: humanizeCode(run.kind)

@Composable
private fun RunPill(run: BrainRun) {
    val (label, tone) = when (run.state(System.currentTimeMillis())) {
        RunState.Running -> R.string.debug_state_running to Tone.Active
        RunState.Queued -> R.string.debug_queued to Tone.Neutral
        RunState.Scheduled -> R.string.debug_scheduled to Tone.Neutral
        RunState.Retrying -> R.string.debug_retrying to Tone.Warn
        RunState.Completed -> R.string.debug_completed to Tone.Good
        RunState.Gated -> R.string.debug_gated to Tone.Neutral
        RunState.Failed -> R.string.debug_failed to Tone.Bad
        RunState.Unknown -> return TonePill(humanizeCode(run.status).ifBlank { stringResource(R.string.debug_unknown) }, Tone.Neutral)
    }
    TonePill(stringResource(label), tone)
}

// --- One run ---

@HiltViewModel
class BrainRunViewModel internal constructor(gateway: DebugGateway, id: String) :
    DebugValueViewModel<BrainRunDetail>({ gateway.call { debug.brainRun(id) } }) {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())

    val kinds = gateway.runKinds(viewModelScope)
}

private const val RUN_POLL_MS = 10_000L

@Composable
internal fun BrainRunScreen(nav: DebugNav, vm: BrainRunViewModel = hiltViewModel()) {
    val run by vm.state.collectAsStateWithLifecycle()
    val kinds by vm.kinds.collectAsStateWithLifecycle()
    LoadOnce(run, vm::refresh)
    if (run.value?.run?.running == true) PollWhileVisible(RUN_POLL_MS) { vm.poll() }
    BrainRunContent(run, kinds, nav, vm::refresh)
}

@Composable
internal fun BrainRunContent(load: DebugLoad<BrainRunDetail>, kinds: List<BrainRunKind>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(load.value?.run?.let { kindLabel(it, kinds) } ?: stringResource(R.string.debug_runs), load, "load this run", nav, onRefresh) { detail ->
        val run = detail.run
        item {
            DebugCard {
                CardTitle(kindLabel(run, kinds)) { RunPill(run) }
                run.lastError?.takeIf { it.isNotBlank() }?.let { Notice(it, OmTheme.colors.danger) }
                run.trigger?.type?.takeIf { it.isNotBlank() }?.let { Fact(stringResource(R.string.debug_trigger), humanizeCode(it)) }
                Fact(stringResource(R.string.debug_attempts), numberText(run.attempts))
                Fact(stringResource(R.string.debug_created), instantText(run.enqueuedAt))
                run.completedAt?.let { Fact(stringResource(R.string.debug_finished), instantText(it)) }
                run.usage?.let { usage ->
                    Fact(
                        stringResource(R.string.debug_tokens),
                        stringResource(R.string.debug_tokens_in_out, numberText(usage.promptTokens), numberText(usage.completionTokens)),
                    )
                    Fact(stringResource(R.string.debug_tool_calls), numberText(usage.toolCalls))
                }
            }
        }
        item { SectionTitle(stringResource(R.string.debug_transcript)) }
        when {
            detail.transcripts.isNotEmpty() -> items(detail.transcripts.size) { index ->
                val transcript = detail.transcripts[index]
                DebugCard(onClick = { nav.open(brainTranscriptRoute(transcript.fileName)) }) {
                    CardTitle(stringResource(R.string.debug_transcript_attempt_n, numberText(transcript.attempt)), chevron = true)
                    Secondary(instantText(transcript.finishedAt))
                }
            }
            run.gateVerdict == "skip" -> item { EmptyNote(stringResource(R.string.debug_gated_note)) }
            else -> item { EmptyNote(stringResource(R.string.debug_no_transcript)) }
        }
        val decisions = detail.decisions + detail.knowledgeDecisions
        if (decisions.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_decisions)) }
            items(detail.decisions.size) { DebugCard { DecisionBody(detail.decisions[it], nav) } }
            items(detail.knowledgeDecisions.size) { DecisionCard(detail.knowledgeDecisions[it], nav) }
        }
    }
}

// --- Decisions, wherever they are listed ---

@Composable
internal fun DecisionCard(decision: BrainDecision, nav: DebugNav) {
    DebugCard(onClick = { nav.open(brainRoute(BrainSection.Decisions, decision.id)) }) {
        CardTitle(decision.title ?: humanizeCode(decision.purpose), chevron = true) { OutcomePill(decision) }
        Secondary(
            listOfNotNull(
                humanizeCode(decision.purpose).takeIf { decision.title != null },
                decision.score?.let { "${stringResource(R.string.debug_score)} ${decimalText(it, 2)}" },
                instantText(decision.createdAt),
            ).joinToString(" · "),
        )
    }
}

@Composable
private fun OutcomePill(decision: BrainDecision) {
    val outcome = decision.outcome?.takeIf { it.isNotBlank() } ?: return
    TonePill(humanizeCode(outcome), if (decision.error != null || outcome == "unavailable") Tone.Warn else Tone.Neutral)
}

/** Everything one judgement recorded, with what was asked and answered folded away. */
@Composable
internal fun DecisionBody(decision: BrainDecision, nav: DebugNav) {
    CardTitle(decision.title ?: humanizeCode(decision.purpose)) { OutcomePill(decision) }
    if (decision.title != null) Secondary(humanizeCode(decision.purpose))
    decision.error?.takeIf { it.isNotBlank() }?.let { Notice(it, OmTheme.colors.danger) }
    decision.score?.let { Fact(stringResource(R.string.debug_score), decimalText(it, 2)) }
    decision.threshold?.let { Fact(stringResource(R.string.debug_threshold), decimalText(it, 2)) }
    decision.outcome?.let { Fact(stringResource(R.string.debug_verdict), humanizeCode(it)) }
    decision.modelId?.let { Fact(stringResource(R.string.debug_model), it) }
    decision.inputTokens?.let { Fact(stringResource(R.string.debug_tokens), numberText(it)) }
    Fact(stringResource(R.string.debug_created), instantText(decision.createdAt))
    decision.judgedInput?.let { Disclosure(stringResource(R.string.debug_judged_input)) { CodeBlock(it.pretty()) } }
    decision.judgedOutput?.let { Disclosure(stringResource(R.string.debug_judged_output)) { CodeBlock(it.pretty()) } }
    decision.input?.takeIf { it.request == null }?.let { Secondary(it.error ?: stringResource(R.string.debug_input_unavailable)) }
    decision.documentId?.let { id ->
        InlineButton(stringResource(R.string.debug_open_document)) { nav.openDocument(id) }
    }
}

// --- One transcript ---

@HiltViewModel
class BrainTranscriptViewModel internal constructor(gateway: DebugGateway, fileName: String) :
    DebugValueViewModel<BrainTranscript>({ gateway.call { debug.brainTranscript(fileName) } }) {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())
}

@Composable
internal fun BrainTranscriptScreen(nav: DebugNav, vm: BrainTranscriptViewModel = hiltViewModel()) {
    val transcript by vm.state.collectAsStateWithLifecycle()
    LoadOnce(transcript, vm::refresh)
    BrainTranscriptContent(transcript, nav, vm::refresh)
}

@Composable
internal fun BrainTranscriptContent(load: DebugLoad<BrainTranscript>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_transcript), load, "load this transcript", nav, onRefresh) { transcript ->
        val steps = transcriptSteps(transcript.events)
        item {
            DebugCard {
                Fact(stringResource(R.string.debug_status), humanizeCode(transcript.outcome))
                transcript.modelName?.let { Fact(stringResource(R.string.debug_model), it) }
                transcript.errorMessage?.takeIf { it.isNotBlank() }?.let { Notice(it, OmTheme.colors.danger) }
                if (transcript.prompt.isNotBlank()) Disclosure(stringResource(R.string.debug_prompt)) { CodeBlock(transcript.prompt) }
            }
        }
        items(steps.size) { TranscriptStepRow(steps[it]) }
        // A run can end with an answer it never streamed; the answer is then only here.
        if (transcript.finalText.isNotBlank() && steps.none { it is TranscriptStep.Said }) {
            item { SectionTitle(stringResource(R.string.debug_final_answer)) }
            item { MarkdownText(transcript.finalText, color = OmTheme.colors.textPrimary) }
        }
        if (steps.isEmpty() && transcript.finalText.isBlank()) item { EmptyNote(stringResource(R.string.debug_nothing)) }
    }
}

@Composable
private fun TranscriptStepRow(step: TranscriptStep) {
    when (step) {
        is TranscriptStep.Said -> MarkdownText(step.text, color = OmTheme.colors.textPrimary)
        is TranscriptStep.Thought -> Secondary(step.text)
        is TranscriptStep.Failed -> Notice(step.message, OmTheme.colors.danger)
        is TranscriptStep.Called -> DebugCard {
            Disclosure(humanizeCode(step.tool)) {
                step.arguments?.let {
                    Secondary(stringResource(R.string.debug_judged_input))
                    CodeBlock(it.pretty())
                }
                step.result?.let {
                    Secondary(stringResource(R.string.debug_judged_output))
                    CodeBlock(it.pretty())
                }
            }
            step.summary?.let { Secondary(it, maxLines = 2) }
        }
    }
}

/** A button for one of the owner's actions, inert while the last one is still running. */
@Composable
internal fun ActionButton(label: String, action: DebugAction, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = !action.running, modifier = Modifier.fillMaxWidth()) { Text(label) }
}
