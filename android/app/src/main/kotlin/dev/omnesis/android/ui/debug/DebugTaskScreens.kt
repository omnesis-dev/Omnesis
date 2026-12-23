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
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.BrainObservation
import dev.omnesis.android.transport.dto.debug.BrainRun
import dev.omnesis.android.transport.dto.debug.BrainTask
import dev.omnesis.android.transport.dto.debug.BrainTaskDetail
import dev.omnesis.android.transport.dto.debug.KnowledgeItem
import dev.omnesis.android.transport.dto.debug.PersonRef
import dev.omnesis.android.transport.dto.debug.Provenance
import dev.omnesis.android.transport.dto.debug.TaskLedgerEntry
import javax.inject.Inject
import kotlinx.coroutines.launch

// A task as the Brain holds it: what it rests on, what is planned for it, and every change made to it.

/** The lists beside a task. */
data class TaskLists(
    val observations: DebugList<BrainObservation> = DebugList(),
    val scheduled: DebugList<BrainRun> = DebugList(),
    val ledger: DebugList<TaskLedgerEntry> = DebugList(),
)

/** Reads the next page of each of the [TaskLists]. */
class TaskListActions(val observations: () -> Unit = {}, val scheduled: () -> Unit = {}, val ledger: () -> Unit = {})

@HiltViewModel
class BrainTaskViewModel internal constructor(gateway: DebugGateway, id: String) : ViewModel() {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())

    private val taskLoader = DebugLoader { gateway.call { debug.brainTask(id) } }
    private val pageLoader = DebugLoader { gateway.call { debug.knowledgeNode(id) } }
    private val observationPager = DebugPager(viewModelScope, BrainObservation::id) { gateway.call { debug.brainTaskObservations(id, it) } }
    private val scheduledPager = DebugPager(viewModelScope, BrainRun::id) { gateway.call { debug.brainTaskScheduled(id, it) } }
    private val ledgerPager = DebugPager(viewModelScope, TaskLedgerEntry::seq) { gateway.call { debug.brainTaskLedger(id, it) } }
    val task = taskLoader.state

    /** What the Brain wrote about the task, for the tasks it wrote about. */
    val page = pageLoader.state
    val observations = observationPager.state
    val scheduled = scheduledPager.state
    val ledger = ledgerPager.state
    val more = TaskListActions(observationPager::loadMore, scheduledPager::loadMore, ledgerPager::loadMore)

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch { taskLoader.load() }
        viewModelScope.launch { pageLoader.load() }
        observationPager.reload()
        scheduledPager.reload()
        ledgerPager.reload()
    }
}

@Composable
internal fun BrainTaskScreen(nav: DebugNav, vm: BrainTaskViewModel = hiltViewModel()) {
    val task by vm.task.collectAsStateWithLifecycle()
    val page by vm.page.collectAsStateWithLifecycle()
    val observations by vm.observations.collectAsStateWithLifecycle()
    val scheduled by vm.scheduled.collectAsStateWithLifecycle()
    val ledger by vm.ledger.collectAsStateWithLifecycle()
    BrainTaskContent(task, page.value != null, TaskLists(observations, scheduled, ledger), nav, vm::refresh, vm.more)
}

@Composable
internal fun BrainTaskContent(
    load: DebugLoad<BrainTaskDetail>,
    hasPage: Boolean,
    lists: TaskLists,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onMore: TaskListActions,
) {
    DebugPage(stringResource(R.string.debug_brain_task), load, "load this task", nav, onRefresh) { detail ->
        val task = detail.loop
        item { TaskCard(task, detail.provenance, hasPage, nav) }
        if (task.actors.isNotEmpty() || task.involved.isNotEmpty() || task.docs.isNotEmpty() || task.blockedBy.isNotEmpty()) {
            item { TaskLinksCard(task, nav) }
        }
        part(R.string.debug_observations, R.string.debug_no_loop_observations, lists.observations, nav, BrainObservation::id, onRefresh, onMore.observations) {
            DebugCard(onClick = { nav.open(brainRoute(BrainSection.Observations, it.id)) }) {
                CardTitle(it.summary, chevron = true) { StatePill(it.state) }
            }
        }
        part(R.string.debug_loop_scheduled, R.string.debug_none_queued, lists.scheduled, nav, BrainRun::id, onRefresh, onMore.scheduled) {
            DebugCard { Link(instantText(it.fireAt)) { nav.open(brainRoute(BrainSection.Runs, it.id)) } }
        }
        part(R.string.debug_loop_ledger, R.string.debug_no_ledger, lists.ledger, nav, TaskLedgerEntry::seq, onRefresh, onMore.ledger) {
            DebugCard(onClick = { nav.open(brainRoute(BrainSection.Runs, it.runId)) }) {
                CardTitle(it.note, chevron = true)
                Secondary("#${it.seq} · ${instantText(it.at)}")
            }
        }
        item {
            DebugCard {
                Fact(stringResource(R.string.debug_confidence), percentText(task.confidence))
                Fact(stringResource(R.string.debug_importance), percentText(task.importance))
                Fact(stringResource(R.string.debug_last_decay_check), instantText(task.lastDecayCheck))
                Fact(stringResource(R.string.debug_decay_checks), numberText(task.decayCheckCount))
            }
        }
    }
}

/** One of the lists beside the task, under its title. */
private fun <T : Any> LazyListScope.part(
    title: Int,
    empty: Int,
    list: DebugList<T>,
    nav: DebugNav,
    key: (T) -> Any,
    onRetry: () -> Unit,
    onMore: () -> Unit,
    row: @Composable (T) -> Unit,
) {
    item { SectionTitle(stringResource(title)) }
    // A list's keys are its own: two lists of one page can hold the same id.
    paged(list, "load this task", nav, { "$title:${key(it)}" }, onRetry, onMore, empty = empty, row = row)
}

@Composable
private fun TaskCard(task: BrainTask, provenance: Provenance?, hasPage: Boolean, nav: DebugNav) {
    DebugCard {
        CardTitle(task.title.ifBlank { task.id }) { StatePill(task.state) }
        if (task.description.isNotBlank()) Body(task.description)
        Fact(stringResource(R.string.debug_kind_deadline), deadlineText(taskDeadline(task.deadline)))
        Fact(stringResource(R.string.debug_created), instantText(task.createdAt))
        Fact(stringResource(R.string.debug_updated), instantText(task.lastUpdate))
        if (task.createdByRun.isNotBlank()) {
            val workflow = provenance?.workflow?.label?.takeIf { it.isNotBlank() }
            Fact(stringResource(R.string.debug_created_by_run), workflow ?: task.createdByRun) {
                nav.open(brainRoute(BrainSection.Runs, task.createdByRun))
            }
        }
        provenance?.modelId?.let { Fact(stringResource(R.string.debug_model), it) }
        if (hasPage) Link(stringResource(R.string.debug_read_page)) { nav.open(brainRoute(BrainSection.Knowledge, task.id)) }
        Link(stringResource(R.string.debug_open_in_tasks)) { nav.openTask(task.id) }
    }
}

@Composable
private fun TaskLinksCard(task: BrainTask, nav: DebugNav) {
    DebugCard {
        People(stringResource(R.string.debug_actors), task.actors, nav)
        People(stringResource(R.string.debug_involved), task.involved, nav)
        if (task.docs.isNotEmpty()) {
            Secondary(stringResource(R.string.debug_documents))
            task.docs.forEach { document ->
                // A document that is gone comes back without a title.
                val id = document.id.orEmpty()
                document.title?.let { title -> Link(title) { nav.openDocument(id) } } ?: Body(id)
            }
        }
        if (task.blockedBy.isNotEmpty()) {
            Secondary(stringResource(R.string.debug_blocked_by))
            task.blockedBy.forEach { id -> Link(id) { nav.open(brainRoute(BRAIN_TASKS, id)) } }
        }
    }
}

@Composable
private fun People(title: String, people: List<PersonRef>, nav: DebugNav) {
    if (people.isEmpty()) return
    Secondary(title)
    people.forEach { person -> person.name?.let { name -> Link(name) { nav.openPerson(person.id, name) } } ?: Body(person.id) }
}

// --- A task that was retired ---

@HiltViewModel
class RetiredTaskViewModel internal constructor(gateway: DebugGateway, id: String) :
    DebugValueViewModel<KnowledgeItem>({ gateway.call { debug.retiredTask(id) } }) {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())
}

@Composable
internal fun RetiredTaskScreen(nav: DebugNav, vm: RetiredTaskViewModel = hiltViewModel()) {
    val task by vm.state.collectAsStateWithLifecycle()
    LoadOnce(task, vm::refresh)
    RetiredTaskContent(task, nav, vm::refresh)
}

@Composable
internal fun RetiredTaskContent(load: DebugLoad<KnowledgeItem>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_brain_task), load, "load this task", nav, onRefresh) { task ->
        item { Notice(stringResource(R.string.debug_retired_note)) }
        item {
            DebugCard {
                CardTitle(task.title.ifBlank { task.id }) { task.state?.let { StatePill(it) } }
                if (task.plainText.isNotBlank()) Body(task.plainText)
                Fact(stringResource(R.string.debug_kind_deadline), deadlineText(task.deadline))
                Fact(stringResource(R.string.debug_importance), percentText(task.importance))
                Fact(stringResource(R.string.debug_recurrences), numberText(task.number("recurrenceCount")?.toLong() ?: 0))
                task.number("cadenceDays")?.let { Fact(stringResource(R.string.debug_cadence), durationText(it * DAY_IN_MS)) }
                Fact(stringResource(R.string.debug_created), instantText(task.number("createdAt")?.toLong()))
                Fact(stringResource(R.string.debug_status_retired), instantText(task.number("retiredAt")?.toLong()))
            }
        }
    }
}
