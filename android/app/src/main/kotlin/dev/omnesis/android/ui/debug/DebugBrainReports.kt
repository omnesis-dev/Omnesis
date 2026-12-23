// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.BootstrapBacklog
import dev.omnesis.android.transport.dto.debug.BootstrapMonth
import dev.omnesis.android.transport.dto.debug.BootstrapStatus
import dev.omnesis.android.transport.dto.debug.BootstrapTimeline
import dev.omnesis.android.transport.dto.debug.BrainBudget
import dev.omnesis.android.transport.dto.debug.BrainInterest
import dev.omnesis.android.transport.dto.debug.BrainNotes
import dev.omnesis.android.transport.dto.debug.CalibrationReport
import dev.omnesis.android.transport.dto.debug.InterestExample
import dev.omnesis.android.transport.dto.debug.InterestLookup
import dev.omnesis.android.transport.dto.debug.InterestSignal
import dev.omnesis.android.transport.dto.debug.SpendRow
import dev.omnesis.android.ui.common.classifyGatewayError
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import javax.inject.Inject
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

// How the Brain works through the owner's history, what it costs, and what it learned to offer.

/** Why the owner's last action did not happen. */
private fun LazyListScope.actionError(action: DebugAction) {
    action.error?.let { error -> item { Notice(classifyGatewayError(error), OmTheme.colors.danger) } }
}

// --- Reading the history ---

@HiltViewModel
class BrainHistoryViewModel internal constructor(private val gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private var recount = false
    private val statusLoader = DebugLoader { gateway.call { debug.bootstrap() } }
    private val timelineLoader = DebugLoader { gateway.call { debug.bootstrapTimeline(cachedOnly = !recount) } }
    private var recountBacklog = false
    private val backlogLoader = DebugLoader {
        gateway.call {
            val count = debug.bootstrapBacklog(cachedOnly = !recountBacklog)
            // With nothing counted yet, the gateway counts once; what it finds is then kept for a while.
            if (count.pending && !recountBacklog) debug.bootstrapBacklog(cachedOnly = false) else count
        }
    }
    private val actions = DebugActions(viewModelScope)
    val status = statusLoader.state
    val timeline = timelineLoader.state
    val backlog = backlogLoader.state
    val action: StateFlow<DebugAction> = actions.state
    val ownerActions: StateFlow<Boolean> = gateway.ownerActions

    init {
        viewModelScope.launch { timelineLoader.load() }
    }

    suspend fun poll() {
        statusLoader.load()
        val counts = status.value.value?.countsBacklog == true
        if (counts && backlog.value == DebugLoad<BootstrapBacklog>()) viewModelScope.launch { backlogLoader.load() }
    }

    fun refresh() {
        viewModelScope.launch { poll() }
    }

    fun recountBacklog() {
        viewModelScope.launch {
            recountBacklog = true
            try {
                backlogLoader.load()
            } finally {
                recountBacklog = false
            }
        }
    }

    /** Has the gateway count again. That reads every document, so it only happens when asked for. */
    fun measure() {
        viewModelScope.launch {
            recount = true
            try {
                timelineLoader.load()
            } finally {
                recount = false
            }
        }
    }

    fun start() = act { debug.startBootstrap() }

    fun setEnabled(enabled: Boolean) = act { debug.setBootstrapEnabled(enabled) }

    private fun act(change: suspend GatewayClients.() -> Unit) = actions.run {
        gateway.call(change)
        statusLoader.load()
    }
}

private const val BOOTSTRAP_POLL_MS = 60_000L

@Composable
internal fun BrainHistoryScreen(nav: DebugNav, vm: BrainHistoryViewModel = hiltViewModel()) {
    val status by vm.status.collectAsStateWithLifecycle()
    val timeline by vm.timeline.collectAsStateWithLifecycle()
    val backlog by vm.backlog.collectAsStateWithLifecycle()
    val action by vm.action.collectAsStateWithLifecycle()
    val ownerActions by vm.ownerActions.collectAsStateWithLifecycle()
    PollWhileVisible(BOOTSTRAP_POLL_MS) { vm.poll() }
    BrainHistoryContent(
        status, timeline, backlog, action, ownerActions, nav, vm::refresh, vm::measure, vm::recountBacklog, vm::start, vm::setEnabled,
    )
}

@Composable
internal fun BrainHistoryContent(
    status: DebugLoad<BootstrapStatus>,
    timeline: DebugLoad<BootstrapTimeline>,
    backlog: DebugLoad<BootstrapBacklog>,
    action: DebugAction,
    ownerActions: Boolean,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onMeasure: () -> Unit,
    onRecount: () -> Unit,
    onStart: () -> Unit,
    onEnabled: (Boolean) -> Unit,
) {
    var confirming by rememberSaveable { mutableStateOf(false) }
    DebugPage(stringResource(R.string.debug_history_read), status, "load how far the Brain has read", nav, onRefresh) { reading ->
        actionError(action)
        item {
            DebugCard {
                CardTitle(bootstrapStateText(reading.state))
                reading.reason?.takeIf { it.isNotBlank() }?.let { Secondary(it) }
                reading.providerOutage?.lastError?.takeIf { it.isNotBlank() }?.let { Notice(it, OmTheme.colors.warning) }
                if (ownerActions) {
                    when (reading.state) {
                        "unstarted" -> ActionButton(stringResource(R.string.debug_boot_start), action) { confirming = true }
                        "off" -> ActionButton(stringResource(R.string.debug_boot_resume), action) { onEnabled(true) }
                        else -> ActionButton(stringResource(R.string.debug_boot_pause), action) { onEnabled(false) }
                    }
                }
            }
        }
        if (reading.countsBacklog && !backlog.unsupported) {
            item { SectionTitle(stringResource(R.string.debug_backlog)) }
            loaded(backlog, "count what is left", nav, onRecount) { count ->
                item { BacklogCard(reading, count, backlog.loading, onRecount) }
            }
        }
        item { SectionTitle(stringResource(R.string.debug_months_title)) }
        loaded(timeline, "count what is left", nav, onMeasure) { count -> months(count, timeline.loading, onMeasure) }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            containerColor = OmTheme.colors.bgSecondary,
            title = { Text(stringResource(R.string.debug_boot_start_title)) },
            text = { Text(stringResource(R.string.debug_boot_start_body)) },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    onStart()
                }) { Text(stringResource(R.string.debug_boot_start)) }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.debug_cancel)) } },
        )
    }
}

@Composable
private fun bootstrapStateText(state: String): String = when (state) {
    "off" -> stringResource(R.string.debug_boot_off)
    "unstarted" -> stringResource(R.string.debug_boot_unstarted)
    "running" -> stringResource(R.string.debug_boot_running)
    "waiting" -> stringResource(R.string.debug_boot_waiting)
    "drained" -> stringResource(R.string.debug_boot_drained)
    else -> humanizeCode(state)
}

@Composable
private fun BacklogCard(status: BootstrapStatus, count: BootstrapBacklog, counting: Boolean, onRecount: () -> Unit) {
    val again = count.canRecount(System.currentTimeMillis())
    DebugCard {
        val remaining = count.remaining
        if (remaining == null) {
            Secondary(stringResource(R.string.debug_not_measured))
        } else {
            Fact(stringResource(R.string.debug_remaining), numberText(remaining))
            // Documents not yet scanned for dates can still join the count, so no pace is stated until they are.
            val growing = count.dateScanPending > 0
            status.daysToRead(remaining)?.takeIf { !growing }?.let { days ->
                val pace = numberText(status.settings?.maxRunsPerDay)
                Secondary(stringResource(R.string.debug_eta_pace, durationText(days * DAY_IN_MS), pace))
            }
            Fact(stringResource(R.string.debug_date_scanned), numberText(count.dateScanned))
            if (growing) {
                Notice(
                    "${stringResource(R.string.debug_growing)} ${stringResource(R.string.debug_scan_growing, numberText(count.dateScanPending))}",
                    OmTheme.colors.warning,
                )
            } else {
                Secondary(stringResource(R.string.debug_scan_caught_up))
            }
            Secondary(stringResource(R.string.debug_measured_at, instantText(count.computedAt)))
            if (!again) Secondary(stringResource(R.string.debug_recount_available, instantText(count.staleAfter)))
        }
        OutlinedButton(onClick = onRecount, enabled = again && !counting, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.debug_measure))
        }
    }
}

private fun LazyListScope.months(count: BootstrapTimeline, counting: Boolean, onMeasure: () -> Unit) {
    val measured = !count.pending && count.computedAt != null
    item {
        DebugCard {
            if (measured) {
                Fact(stringResource(R.string.debug_remaining), numberText(count.months.sumOf { it.remaining }))
                Secondary(stringResource(R.string.debug_measured_at, instantText(count.computedAt)))
            } else {
                Secondary(stringResource(R.string.debug_not_measured))
            }
            OutlinedButton(onClick = onMeasure, enabled = !counting, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.debug_measure))
            }
        }
    }
    if (measured) items(count.months.size) { MonthRow(count.months[it]) }
}

@Composable
private fun MonthRow(month: BootstrapMonth) {
    DebugCard {
        Fact(monthText(month.month), stringResource(R.string.debug_read_of, numberText(month.read), numberText(month.total)))
        LinearProgressIndicator(
            progress = { if (month.total > 0) month.read.toFloat() / month.total else 1f },
            color = OmTheme.colors.accent,
            trackColor = OmTheme.colors.bgTertiary,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun monthText(month: String): String = formatMonth(month, currentLocale())

/** `2026-12` in words, or as it came when it is not a month. */
internal fun formatMonth(month: String, locale: Locale): String =
    runCatching { YearMonth.parse(month).format(DateTimeFormatter.ofPattern("LLLL yyyy", locale)) }.getOrDefault(month)

// --- Spend ---

/** What was used over [days] days, and what today allows when the gateway said. */
data class SpendReading(val days: Int, val rows: List<SpendRow>, val budget: BrainBudget?)

private const val SPEND_DAYS = 14

@HiltViewModel
class BrainSpendViewModel internal constructor(gateway: DebugGateway) :
    DebugValueViewModel<SpendReading>({
        gateway.call { SpendReading(SPEND_DAYS, debug.brainSpend(SPEND_DAYS), debug.brainBudget()) }
    }) {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))
}

private const val BUDGET_POLL_MS = 60_000L

@Composable
internal fun BrainSpendScreen(nav: DebugNav, vm: BrainSpendViewModel = hiltViewModel()) {
    val spend by vm.state.collectAsStateWithLifecycle()
    PollWhileVisible(BUDGET_POLL_MS) { vm.poll() }
    BrainSpendContent(spend, nav, vm::refresh)
}

@Composable
internal fun BrainSpendContent(load: DebugLoad<SpendReading>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_spend), load, "load what the Brain used", nav, onRefresh) { reading ->
        reading.budget?.let { budget ->
            item {
                DebugCard {
                    CardTitle(stringResource(R.string.debug_today_spend))
                    budget.exhausted?.reason?.let { Notice(it, OmTheme.colors.warning) }
                    Fact(stringResource(R.string.debug_tokens), limitText(budget.usedTokens, budget.dailyTokens))
                    Fact(stringResource(R.string.debug_runs), limitText(budget.usedRuns, budget.dailyRuns))
                    budget.breakdown?.cacheHitRate?.let { Fact(stringResource(R.string.debug_cached_share), percentText(it)) }
                    if (budget.dailyTokens == null && budget.dailyRuns == null) Secondary(stringResource(R.string.debug_no_limit))
                }
            }
        }
        item { SectionTitle(stringResource(R.string.debug_last_days_n, numberText(reading.days))) }
        val days = reading.rows.byDay()
        if (days.isEmpty()) {
            item { EmptyNote(stringResource(R.string.debug_nothing)) }
        } else {
            item {
                DebugCard {
                    Bars(days.map { it.second.toDouble() }, Modifier.height(56.dp))
                    Secondary("${dayText(days.first().first)} – ${dayText(days.last().first)}")
                }
            }
            item { SectionTitle(stringResource(R.string.debug_by_work)) }
            val work = reading.rows.byWork()
            items(work.size) { index ->
                val row = work[index]
                DebugCard {
                    CardTitle(row.label)
                    Fact(
                        stringResource(R.string.debug_tokens),
                        stringResource(R.string.debug_tokens_in_out, numberText(row.promptTokens), numberText(row.completionTokens)),
                    )
                    if (row.runs > 0) Fact(stringResource(R.string.debug_runs), numberText(row.runs))
                }
            }
        }
    }
}

@Composable
private fun limitText(used: Long, limit: Long?): String =
    if (limit == null) numberText(used) else stringResource(R.string.debug_of_limit, numberText(used), numberText(limit))

@Composable
internal fun dayText(day: String): String {
    val locale = currentLocale()
    return runCatching { formatDay(LocalDate.parse(day), locale) }.getOrDefault(day)
}

// --- What interests the owner ---

@HiltViewModel
class BrainInterestViewModel internal constructor(private val gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private var subject = ""
    private val interestLoader = DebugLoader { gateway.call { debug.brainInterest() } }
    private val lookupLoader = DebugLoader { gateway.call { debug.interestLookup(subject) } }
    private val actions = DebugActions(viewModelScope)
    val interest = interestLoader.state
    val lookup = lookupLoader.state
    val action: StateFlow<DebugAction> = actions.state
    val ownerActions: StateFlow<Boolean> = gateway.ownerActions

    fun refresh() {
        viewModelScope.launch { interestLoader.load() }
    }

    fun tryOut(text: String) {
        subject = text.trim()
        if (subject.isNotEmpty()) viewModelScope.launch { lookupLoader.load(clear = true) }
    }

    /** Undoes withholding a suggestion, so it is offered after all. */
    fun offerAgain(seq: Long) = actions.run {
        gateway.call { tasks.undo(seq) }
        interestLoader.load()
    }
}

@Composable
internal fun BrainInterestScreen(nav: DebugNav, vm: BrainInterestViewModel = hiltViewModel()) {
    val interest by vm.interest.collectAsStateWithLifecycle()
    val lookup by vm.lookup.collectAsStateWithLifecycle()
    val action by vm.action.collectAsStateWithLifecycle()
    val ownerActions by vm.ownerActions.collectAsStateWithLifecycle()
    LoadOnce(interest, vm::refresh)
    BrainInterestContent(interest, lookup, action, ownerActions, nav, vm::refresh, vm::tryOut, vm::offerAgain)
}

@Composable
internal fun BrainInterestContent(
    interest: DebugLoad<BrainInterest>,
    lookup: DebugLoad<InterestLookup>,
    action: DebugAction,
    ownerActions: Boolean,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onLookup: (String) -> Unit,
    onOfferAgain: (Long) -> Unit,
) {
    var subject by rememberSaveable { mutableStateOf("") }
    var wanted by rememberSaveable { mutableStateOf("") }
    var interested by rememberSaveable { mutableStateOf<Boolean?>(null) }
    DebugPage(stringResource(R.string.debug_interest), interest, "load what interests you", nav, onRefresh) { value ->
        actionError(action)
        item {
            DebugCard {
                Figures(
                    stringResource(R.string.debug_interested) to numberText(value.counts.positive),
                    stringResource(R.string.debug_not_interested) to numberText(value.counts.negative),
                )
            }
        }
        item {
            DebugCard {
                CardTitle(stringResource(R.string.debug_lookup))
                Secondary(stringResource(R.string.debug_lookup_hint))
                OutlinedTextField(subject, { subject = it }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedButton(
                    onClick = { onLookup(subject) },
                    enabled = subject.isNotBlank() && !lookup.loading,
                    modifier = Modifier.fillMaxWidth(),
                ) { Text(stringResource(R.string.debug_lookup)) }
                lookup.error?.let { Notice(classifyGatewayError(it), OmTheme.colors.danger) }
                lookup.value?.let { LookupBody(it) }
            }
        }
        if (value.withheld.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_withheld)) }
            items(value.withheld.size) { index ->
                val suggestion = value.withheld[index]
                DebugCard {
                    CardTitle(suggestion.title)
                    suggestion.note?.takeIf { it.isNotBlank() }?.let { Secondary(it) }
                    Secondary(instantText(suggestion.at))
                    if (ownerActions) ActionButton(stringResource(R.string.debug_offer_again), action) { onOfferAgain(suggestion.seq) }
                }
            }
        }
        item { SectionTitle(stringResource(R.string.debug_signals)) }
        item {
            Choices(
                listOf(
                    null to stringResource(R.string.debug_all_kinds),
                    true to stringResource(R.string.debug_interested),
                    false to stringResource(R.string.debug_not_interested),
                ),
                interested,
            ) { interested = it }
        }
        item { FilterField(stringResource(R.string.debug_search_signals), wanted) { wanted = it } }
        val signals = value.signals.matching(wanted, interested)
        if (signals.isEmpty()) item { EmptyNote(stringResource(R.string.debug_nothing)) }
        items(signals.size) { SignalCard(signals[it]) }
        if (value.decisions.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_decisions)) }
            items(value.decisions.size) { DebugCard { DecisionBody(value.decisions[it], nav) } }
        }
    }
}

@Composable
private fun LookupBody(lookup: InterestLookup) {
    val found = lookup.result
    val positive = found?.positive.orEmpty() + found?.statements.orEmpty().filter { it.direction != "less" }
    val negative = found?.negative.orEmpty() + found?.statements.orEmpty().filter { it.direction == "less" }
    if (positive.isEmpty() && negative.isEmpty()) Secondary(stringResource(R.string.debug_no_match))
    ExampleList(stringResource(R.string.debug_interested), positive)
    ExampleList(stringResource(R.string.debug_not_interested), negative)
}

@Composable
private fun ExampleList(title: String, examples: List<InterestExample>) {
    if (examples.isEmpty()) return
    Text(title, style = MaterialTheme.typography.labelMedium, color = OmTheme.colors.textSecondary)
    examples.forEach { Fact(it.text, percentText(it.similarity)) }
}

@Composable
private fun SignalCard(signal: InterestSignal) {
    DebugCard {
        CardTitle(signal.text) {
            if (signal.polarity > 0) TonePill(stringResource(R.string.debug_interested), Tone.Good)
            else TonePill(stringResource(R.string.debug_not_interested), Tone.Neutral)
        }
        signal.note?.takeIf { it.isNotBlank() }?.let { Secondary(it) }
        Secondary("${humanizeCode(signal.kind)} · ${instantText(signal.createdAt)}")
    }
}

// --- Calibration ---

@HiltViewModel
class BrainCalibrationViewModel internal constructor(gateway: DebugGateway) :
    DebugValueViewModel<CalibrationReport>({ gateway.call { debug.brainCalibration() } }) {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))
}

@Composable
internal fun BrainCalibrationScreen(nav: DebugNav, vm: BrainCalibrationViewModel = hiltViewModel()) {
    val report by vm.state.collectAsStateWithLifecycle()
    LoadOnce(report, vm::refresh)
    BrainCalibrationContent(report, nav, vm::refresh)
}

@Composable
internal fun BrainCalibrationContent(load: DebugLoad<CalibrationReport>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_calibration), load, "load the calibration", nav, onRefresh) { report ->
        item { Secondary(stringResource(R.string.debug_calibration_hint)) }
        if (report.families.isEmpty()) item { EmptyNote(stringResource(R.string.debug_nothing)) }
        items(report.families.size) { index ->
            val family = report.families[index]
            DebugCard {
                CardTitle(
                    when (family.family) {
                        "doc-annotation" -> stringResource(R.string.debug_kind_doc_note)
                        "person-annotation" -> stringResource(R.string.debug_kind_person_note)
                        else -> humanizeCode(family.family)
                    },
                )
                Secondary(stringResource(R.string.debug_labelled_n, numberText(family.labeled), numberText(family.total)))
                family.ece?.let { Fact(stringResource(R.string.debug_expected_error), percentText(it)) }
                // A band nothing was labelled in has no rate to state.
                family.bins.filter { it.n > 0 }.forEach { bin ->
                    HorizontalDivider(color = OmTheme.colors.border)
                    Body("${stringResource(R.string.debug_confidence)} ${percentText(bin.lo)} – ${percentText(bin.hi)}")
                    Fact(stringResource(R.string.debug_samples), numberText(bin.n))
                    Fact(stringResource(R.string.debug_mean_stated), percentText(bin.meanConfidence))
                    Fact(stringResource(R.string.debug_observed), percentText(bin.empiricalCorrectness))
                    Fact(stringResource(R.string.debug_gap), percentText(bin.gap))
                }
            }
        }
    }
}

// --- Behavioral notes ---

@HiltViewModel
class BrainNotesViewModel internal constructor(gateway: DebugGateway) :
    DebugValueViewModel<BrainNotes>({ gateway.call { debug.brainNotes() } }) {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))
}

@Composable
internal fun BrainNotesScreen(nav: DebugNav, vm: BrainNotesViewModel = hiltViewModel()) {
    val notes by vm.state.collectAsStateWithLifecycle()
    LoadOnce(notes, vm::refresh)
    BrainNotesContent(notes, nav, vm::refresh)
}

@Composable
internal fun BrainNotesContent(load: DebugLoad<BrainNotes>, nav: DebugNav, onRefresh: () -> Unit) {
    var raw by rememberSaveable { mutableStateOf(false) }
    DebugPage(stringResource(R.string.debug_behavioral_notes), load, "load the behavioral notes", nav, onRefresh) { notes ->
        item { Secondary(stringResource(R.string.debug_behavioral_notes_hint)) }
        if (notes.content.isBlank()) {
            item { EmptyNote(stringResource(R.string.debug_behavioral_notes_empty)) }
        } else {
            item { ReadableOrRaw(raw) { raw = it } }
            item { if (raw) CodeBlock(notes.content) else MarkdownText(notes.content, color = OmTheme.colors.textPrimary) }
        }
    }
}
