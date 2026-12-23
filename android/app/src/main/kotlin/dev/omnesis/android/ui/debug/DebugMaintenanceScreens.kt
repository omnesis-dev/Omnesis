// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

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
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.KnowledgeBatch
import dev.omnesis.android.transport.dto.debug.KnowledgeStatus
import dev.omnesis.android.transport.dto.debug.KnowledgeWork
import dev.omnesis.android.transport.dto.debug.PendingWork
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

// The work of keeping the pages current: what waits, and the batches it was done in.

/** Which batches are listed. `null` leaves that side open. */
data class BatchFilter(val status: String = "all", val tier: String? = null, val reason: String? = null)

@HiltViewModel
class BrainMaintenanceViewModel internal constructor(gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val statusLoader = DebugLoader { gateway.call { debug.knowledgeStatus() } }
    private val _filter = MutableStateFlow(BatchFilter())
    val filter: StateFlow<BatchFilter> = _filter.asStateFlow()
    private val pager = DebugPager(viewModelScope, KnowledgeBatch::id) { cursor ->
        val (status, tier, reason) = _filter.value
        gateway.call { debug.knowledgeBatches(status, tier, reason, cursor) }
    }
    val status = statusLoader.state
    val batches = pager.state

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch { statusLoader.load() }
        pager.reload()
    }

    fun setFilter(filter: BatchFilter) {
        _filter.value = filter
        pager.reload(clear = true)
    }

    fun more() = pager.loadMore()
}

@Composable
internal fun BrainMaintenanceScreen(nav: DebugNav, vm: BrainMaintenanceViewModel = hiltViewModel()) {
    val status by vm.status.collectAsStateWithLifecycle()
    val batches by vm.batches.collectAsStateWithLifecycle()
    val filter by vm.filter.collectAsStateWithLifecycle()
    BrainMaintenanceContent(status, batches, filter, nav, vm::setFilter, vm::refresh, vm::more)
}

@Composable
internal fun BrainMaintenanceContent(
    status: DebugLoad<KnowledgeStatus>,
    batches: DebugList<KnowledgeBatch>,
    filter: BatchFilter,
    nav: DebugNav,
    onFilter: (BatchFilter) -> Unit,
    onRefresh: () -> Unit,
    onMore: () -> Unit,
) {
    DebugListPage(
        stringResource(R.string.debug_maintenance),
        batches,
        "load the maintenance work",
        nav,
        onRefresh,
        onMore,
        key = KnowledgeBatch::id,
        header = {
            status.value?.let { counts ->
                val waiting = counts.work.waiting()
                item {
                    DebugCard {
                        CardTitle(stringResource(R.string.debug_pending_work)) { Body(numberText(waiting.sumOf { it.count })) }
                        waiting.forEach { WaitingRow(it, nav) }
                    }
                }
            }
            item { SectionTitle(stringResource(R.string.debug_batches)) }
            item {
                Choices(
                    listOf(
                        "all" to stringResource(R.string.debug_all),
                        "active" to stringResource(R.string.debug_active),
                        "history" to stringResource(R.string.debug_history),
                    ),
                    filter.status,
                ) { onFilter(filter.copy(status = it)) }
            }
            item {
                Choices(
                    listOf<Pair<String?, String>>(null to stringResource(R.string.debug_all_tiers)) + workTiers.map { it to tierText(it) },
                    filter.tier,
                ) { onFilter(filter.copy(tier = it)) }
            }
            item {
                Choices(
                    listOf<Pair<String?, String>>(null to stringResource(R.string.debug_all_reasons)) + workReasons.map { it to reasonText(it) },
                    filter.reason,
                ) { onFilter(filter.copy(reason = it)) }
            }
        },
    ) { batch ->
        DebugCard(onClick = { nav.open(brainRoute(BrainSection.Maintenance, batch.id)) }) {
            CardTitle(batchTitle(batch), chevron = true) { StatusPill(batch.status) }
            Secondary("${tierText(batch.tier)} · ${instantText(batch.finishedAt ?: batch.createdAt)}")
        }
    }
}

/** One group of waiting work, which opens on what is in it. */
@Composable
private fun WaitingRow(group: KnowledgeWork, nav: DebugNav) {
    Fact("${tierText(group.tier)} · ${reasonText(group.reason)}", numberText(group.count)) { nav.open(pendingWorkRoute(group)) }
    val due = group.nextDueAt?.let { stringResource(R.string.debug_eligible, instantText(it)) }
    Secondary(listOfNotNull(readinessText(group.readiness), due).joinToString(" · "))
}

private val workTiers = listOf("immediate", "soon", "routine")
private val workReasons = listOf("change", "discovery", "review", "root", "upgrade")

@Composable
private fun batchTitle(batch: KnowledgeBatch): String =
    batch.reasons.map { reasonText(it) }.joinToString(", ").ifBlank { batch.id }

@Composable
internal fun tierText(tier: String): String = when (tier) {
    "immediate" -> stringResource(R.string.debug_tier_immediate)
    "soon" -> stringResource(R.string.debug_tier_soon)
    "routine" -> stringResource(R.string.debug_tier_routine)
    else -> humanizeCode(tier)
}

@Composable
internal fun reasonText(reason: String): String = when (reason) {
    "change" -> stringResource(R.string.debug_reason_change)
    "discovery" -> stringResource(R.string.debug_reason_discovery)
    "review" -> stringResource(R.string.debug_reason_review)
    "root" -> stringResource(R.string.debug_reason_root)
    "upgrade" -> stringResource(R.string.debug_reason_upgrade)
    else -> humanizeCode(reason)
}

@Composable
private fun StatusPill(status: String) = when (status) {
    "completed" -> TonePill(stringResource(R.string.debug_completed), Tone.Good)
    "failed" -> TonePill(stringResource(R.string.debug_failed), Tone.Bad)
    "running" -> TonePill(stringResource(R.string.debug_state_running), Tone.Active)
    else -> TonePill(humanizeCode(status), Tone.Neutral)
}

@HiltViewModel
class BrainBatchViewModel internal constructor(gateway: DebugGateway, id: String) :
    DebugValueViewModel<KnowledgeBatch>({ gateway.call { debug.knowledgeBatch(id) } }) {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())
}

@Composable
internal fun BrainBatchScreen(nav: DebugNav, vm: BrainBatchViewModel = hiltViewModel()) {
    val batch by vm.state.collectAsStateWithLifecycle()
    LoadOnce(batch, vm::refresh)
    BrainBatchContent(batch, nav, vm::refresh)
}

@Composable
internal fun BrainBatchContent(load: DebugLoad<KnowledgeBatch>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_maintenance), load, "load this batch", nav, onRefresh) { batch ->
        item {
            DebugCard {
                CardTitle(batchTitle(batch)) { StatusPill(batch.status) }
                Fact(stringResource(R.string.debug_tier), tierText(batch.tier))
                Fact(stringResource(R.string.debug_created), instantText(batch.createdAt))
                batch.finishedAt?.let { Fact(stringResource(R.string.debug_finished), instantText(it)) }
                batch.runId?.let { run ->
                    InlineButton(stringResource(R.string.debug_runs)) { nav.open(brainRoute(BrainSection.Runs, run)) }
                }
            }
        }
        if (batch.frontier.isNotEmpty()) {
            item {
                DebugCard {
                    CardTitle(stringResource(R.string.debug_items)) { Body(numberText(batch.frontier.size)) }
                    batch.frontier.forEach { Fact(humanizeCode(it.status), it.nodeId, onClick = frontierTarget(it.nodeId, nav)) }
                }
            }
        }
        if (batch.decisions.items.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_decisions)) }
            items(batch.decisions.items.size) { DecisionCard(batch.decisions.items[it], nav) }
            if (batch.decisions.truncated) item { Secondary(stringResource(R.string.debug_more_checks)) }
        }
    }
}

// --- What waits in one group ---

/** What waiting work waits for, as the gateway names it. */
@Composable
internal fun readinessText(readiness: String?): String = when (readiness) {
    null -> stringResource(R.string.debug_scheduled)
    "pending_content" -> stringResource(R.string.debug_awaiting_content)
    "derivation" -> stringResource(R.string.debug_processing)
    "awaiting_urgency" -> stringResource(R.string.debug_awaiting_urgency)
    // Any other code is the reason the last attempt gave.
    else -> stringResource(R.string.debug_awaiting_retry)
}

@HiltViewModel
class PendingWorkViewModel internal constructor(gateway: DebugGateway, val group: KnowledgeWork) : ViewModel() {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) : this(
        SessionDebugGateway(session),
        KnowledgeWork(tier = saved.get<String>("tier").orEmpty(), reason = saved.get<String>("reason").orEmpty(), readiness = saved["readiness"]),
    )

    private val pager = DebugPager(viewModelScope, PendingWork::id) { cursor ->
        gateway.call { debug.pendingWork(group.tier, group.reason, group.readiness, cursor) }
    }
    val items = pager.state

    init {
        pager.reload()
    }

    fun refresh() = pager.reload()

    fun more() = pager.loadMore()
}

@Composable
internal fun PendingWorkScreen(nav: DebugNav, vm: PendingWorkViewModel = hiltViewModel()) {
    val items by vm.items.collectAsStateWithLifecycle()
    PendingWorkContent(vm.group, items, nav, vm::refresh, vm::more)
}

@Composable
internal fun PendingWorkContent(
    group: KnowledgeWork,
    items: DebugList<PendingWork>,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onMore: () -> Unit,
) {
    DebugListPage(
        stringResource(R.string.debug_pending_work),
        items,
        "load the waiting work",
        nav,
        onRefresh,
        onMore,
        key = PendingWork::id,
        header = {
            item { SectionTitle("${tierText(group.tier)} · ${reasonText(group.reason)}") }
            item { Secondary(readinessText(group.readiness)) }
        },
        empty = R.string.debug_pending_empty,
    ) { work ->
        DebugCard {
            // Nothing opens for a subject the gateway no longer names.
            val title = work.subjectRef?.title?.takeIf { it.isNotBlank() }
            if (title != null) Link(title, frontierTarget(work.nodeId, nav)) else CardTitle(stringResource(R.string.debug_unknown))
            Secondary(stringResource(R.string.debug_eligible, instantText(work.dueAt)))
            work.decisions.items.forEach { DecisionBody(it, nav) }
            if (work.decisions.items.isEmpty()) Secondary(stringResource(R.string.debug_no_judgement))
            if (work.decisions.truncated) Secondary(stringResource(R.string.debug_more_checks))
        }
    }
}
