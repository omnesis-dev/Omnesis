// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.BrainDecision
import dev.omnesis.android.transport.dto.debug.BrainObservation
import dev.omnesis.android.transport.dto.debug.BrainObservationDetail
import dev.omnesis.android.transport.dto.debug.KnowledgeConnection
import dev.omnesis.android.transport.dto.debug.KnowledgeItem
import dev.omnesis.android.transport.dto.debug.KnowledgeNode
import dev.omnesis.android.transport.dto.debug.KnowledgeNodeRef
import dev.omnesis.android.transport.dto.debug.KnowledgeRevision
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

// What the Brain knows and noticed, and the work that keeps it current.

// --- Knowledge ---

private val knowledgeKinds = listOf(
    "root" to R.string.debug_kind_root,
    "wiki" to R.string.debug_kind_wiki,
    "loop" to R.string.debug_kind_loop,
    "doc_annotation" to R.string.debug_kind_doc_note,
    "person_annotation" to R.string.debug_kind_person_note,
    "observation" to R.string.debug_observations,
)

@Composable
private fun knowledgeKindText(kind: String): String =
    knowledgeKinds.firstOrNull { it.first == kind }?.let { stringResource(it.second) } ?: humanizeCode(kind)

@HiltViewModel
class BrainKnowledgeViewModel internal constructor(gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val _kind = MutableStateFlow<String?>(null)
    private val _status = MutableStateFlow<String?>(null)
    val kind: StateFlow<String?> = _kind.asStateFlow()
    val status: StateFlow<String?> = _status.asStateFlow()
    private val pager = DebugPager(viewModelScope, KnowledgeItem::id) { cursor ->
        gateway.call { debug.knowledge(_kind.value, _status.value, cursor) }
    }
    val items = pager.state

    init {
        pager.reload()
    }

    /** Each kind has states of its own, so the one asked for goes with the kind it was chosen under. */
    fun setKind(kind: String?) {
        _kind.value = kind
        _status.value = null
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
internal fun BrainKnowledgeScreen(nav: DebugNav, vm: BrainKnowledgeViewModel = hiltViewModel()) {
    val items by vm.items.collectAsStateWithLifecycle()
    val kind by vm.kind.collectAsStateWithLifecycle()
    val status by vm.status.collectAsStateWithLifecycle()
    BrainKnowledgeContent(items, kind, status, nav, vm::setKind, vm::setStatus, vm::refresh, vm::more)
}

@Composable
internal fun BrainKnowledgeContent(
    items: DebugList<KnowledgeItem>,
    kind: String?,
    status: String?,
    nav: DebugNav,
    onKind: (String?) -> Unit,
    onStatus: (String?) -> Unit,
    onRefresh: () -> Unit,
    onMore: () -> Unit,
) {
    var text by rememberSaveable { mutableStateOf("") }
    var onlyReview by rememberSaveable { mutableStateOf(false) }
    var sort by rememberSaveable { mutableStateOf(TaskSort.Updated) }
    val states = libraryStates(kind)
    // Tasks and observations are narrowed by their state instead.
    val matching = items.items.matching(text, onlyReview && states.isEmpty())
    DebugListPage(
        stringResource(R.string.debug_knowledge),
        items,
        "load what the Brain knows",
        nav,
        onRefresh,
        onMore,
        key = KnowledgeItem::id,
        header = {
            item {
                Choices(
                    listOf<Pair<String?, String>>(null to stringResource(R.string.debug_all_kinds)) +
                        knowledgeKinds.map { (code, label) -> code to stringResource(label) },
                    kind,
                    onKind,
                )
            }
            item {
                if (states.isEmpty()) {
                    Choices(
                        listOf(false to stringResource(R.string.debug_all_statuses), true to stringResource(R.string.debug_needs_review)),
                        onlyReview,
                    ) { onlyReview = it }
                } else {
                    Choices(
                        listOf<Pair<String?, String>>(null to stringResource(R.string.debug_all_statuses)) +
                            states.map { it to stateText(it) },
                        status,
                        onStatus,
                    )
                }
            }
            if (kind == TASK_KIND) {
                item {
                    Choices(
                        listOf(
                            TaskSort.Updated to stringResource(R.string.debug_sort_updated),
                            TaskSort.Deadline to stringResource(R.string.debug_sort_deadline),
                            TaskSort.Importance to stringResource(R.string.debug_sort_importance),
                        ),
                        sort,
                    ) { sort = it }
                }
            }
            item { FilterField(stringResource(R.string.debug_search_entries), text) { text = it } }
        },
        shown = if (kind == TASK_KIND) matching.ordered(sort) else matching,
    ) { item -> LibraryCard(item, nav) }
}

private const val TASK_KIND = "loop"
private const val OBSERVATION_KIND = "observation"
private const val RETIRED_TYPE = "retired-loop"

/** The states the gateway can narrow [kind] by. None for pages, which have no state. */
private fun libraryStates(kind: String?): List<String> = when (kind) {
    TASK_KIND -> listOf("active", "resolved", "retired", "open", "snoozed", "done", "dismissed", "decayed", "deleted")
    OBSERVATION_KIND -> listOf("open", "live", "held", "shipped", "dropped")
    else -> emptyList()
}

@Composable
private fun LibraryCard(item: KnowledgeItem, nav: DebugNav) {
    val route = when {
        item.libraryType == RETIRED_TYPE -> brainRoute(RETIRED_TASKS, item.id)
        item.kind == TASK_KIND -> brainRoute(BRAIN_TASKS, item.id)
        item.kind == OBSERVATION_KIND -> brainRoute(BrainSection.Observations, item.id)
        else -> brainRoute(BrainSection.Knowledge, item.id)
    }
    DebugCard(onClick = { nav.open(route) }) {
        CardTitle(item.title.ifBlank { item.id }, chevron = true) {
            when {
                item.validity.needsReview() -> TonePill(stringResource(R.string.debug_needs_review), Tone.Warn)
                item.libraryType == RETIRED_TYPE -> TonePill(stringResource(R.string.debug_status_retired), Tone.Neutral)
                else -> item.state?.let { StatePill(it) }
            }
        }
        if (item.plainText.isNotBlank()) Secondary(item.plainText, maxLines = 3)
        item.deadline?.let { Secondary("${stringResource(R.string.debug_kind_deadline)}: ${deadlineText(it)}") }
        Secondary("${knowledgeKindText(item.kind)} · ${instantText(item.updatedAt)}")
    }
}

/** The words for the state of a task or an observation. */
@Composable
internal fun stateText(state: String): String = when (state) {
    "active" -> stringResource(R.string.debug_active)
    "resolved" -> stringResource(R.string.debug_status_resolved)
    "retired" -> stringResource(R.string.debug_status_retired)
    "open" -> stringResource(R.string.debug_obs_open)
    "snoozed" -> stringResource(R.string.debug_status_snoozed)
    "done" -> stringResource(R.string.debug_status_done)
    "dismissed" -> stringResource(R.string.debug_status_dismissed)
    "decayed" -> stringResource(R.string.debug_status_decayed)
    "deleted" -> stringResource(R.string.debug_status_deleted)
    "live" -> stringResource(R.string.debug_obs_live)
    "held" -> stringResource(R.string.debug_obs_held)
    "shipped" -> stringResource(R.string.debug_obs_shipped)
    "dropped" -> stringResource(R.string.debug_obs_dropped)
    else -> humanizeCode(state)
}

@Composable
internal fun StatePill(state: String) = TonePill(
    stateText(state),
    when (state) {
        "open", "live" -> Tone.Active
        "held" -> Tone.Warn
        "done", "shipped" -> Tone.Good
        else -> Tone.Neutral
    },
)

@Composable
internal fun deadlineText(deadline: BrainDeadline?): String {
    if (deadline == null) return stringResource(R.string.debug_not_set)
    val day = deadline.day?.let { dayText(it.toString()) }
    val due = when {
        deadline.kind == "any_time" -> stringResource(R.string.debug_deadline_any)
        day == null -> null
        deadline.kind == "by" -> stringResource(R.string.debug_deadline_by, day)
        deadline.kind == "on_day" -> stringResource(R.string.debug_deadline_on, day)
        deadline.kind == "approximate" -> stringResource(R.string.debug_deadline_around, day)
        else -> day
    }
    return listOfNotNull(due, deadline.note).joinToString(" · ").ifEmpty { MISSING }
}

@HiltViewModel
class BrainKnowledgeNodeViewModel internal constructor(gateway: DebugGateway, id: String) : ViewModel() {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())

    private val nodeLoader = DebugLoader { gateway.call { debug.knowledgeNode(id) } }
    private val historyLoader = DebugLoader { gateway.call { debug.knowledgeHistory(id) } }
    private val connectionPager = DebugPager(viewModelScope, ::connectionKey) { cursor ->
        gateway.call { debug.knowledgeConnections(id, cursor) }
    }
    val node = nodeLoader.state
    val history = historyLoader.state
    val connections = connectionPager.state

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch { nodeLoader.load() }
        viewModelScope.launch { historyLoader.load() }
        connectionPager.reload()
    }

    fun moreConnections() = connectionPager.loadMore()
}

/** The same reference can run both ways, so a direction is part of what makes one distinct. */
private fun connectionKey(connection: KnowledgeConnection): String = "${connection.direction}:${connection.id}"

@Composable
internal fun BrainKnowledgeNodeScreen(nav: DebugNav, vm: BrainKnowledgeNodeViewModel = hiltViewModel()) {
    val node by vm.node.collectAsStateWithLifecycle()
    val connections by vm.connections.collectAsStateWithLifecycle()
    val history by vm.history.collectAsStateWithLifecycle()
    BrainKnowledgeNodeContent(node, connections, history, nav, vm::refresh, vm::moreConnections)
}

@Composable
internal fun BrainKnowledgeNodeContent(
    node: DebugLoad<KnowledgeNode>,
    connections: DebugList<KnowledgeConnection>,
    history: DebugLoad<List<KnowledgeRevision>>,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onMoreConnections: () -> Unit,
) {
    val title = node.value?.let { knowledgeKindText(it.kind) } ?: stringResource(R.string.debug_knowledge)
    var raw by rememberSaveable { mutableStateOf(false) }
    DebugPage(title, node, "load this page", nav, onRefresh) { page ->
        item { SectionTitle(page.title.ifBlank { page.id }) }
        if (page.validity.needsReview()) item { Notice(stringResource(R.string.debug_stale_body), OmTheme.colors.warning) }
        if (page.markdown.isNotBlank()) item { ReadableOrRaw(raw) { raw = it } }
        item {
            val body = withoutClaimTags(page.markdown).ifBlank { page.plainText }
            when {
                raw && page.markdown.isNotBlank() -> CodeBlock(page.markdown)
                body.isNotBlank() -> MarkdownText(body, color = OmTheme.colors.textPrimary)
            }
        }
        item {
            DebugCard {
                Fact(stringResource(R.string.debug_updated), instantText(page.updatedAt))
                Fact(stringResource(R.string.debug_created), instantText(page.createdAt))
            }
        }
        if (page.claims.isNotEmpty()) {
            item {
                DebugCard {
                    Disclosure("${stringResource(R.string.debug_claims)} · ${numberText(page.claims.size)}") {
                        page.claims.forEach { claim ->
                            Body(claim.text)
                            VerificationPill(claim.verification)
                        }
                    }
                }
            }
        }
        item { SectionTitle(stringResource(R.string.debug_connections)) }
        loaded(connections.first, "load the connections", nav, onRefresh) {
            val (from, to) = connections.items.partition { it.direction == "outgoing" }
            if (connections.items.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_connections)) }
            if (from.isNotEmpty()) item { ConnectionsCard(stringResource(R.string.debug_refs_from), from, nav) }
            if (to.isNotEmpty()) item { ConnectionsCard(stringResource(R.string.debug_refs_to), to, nav) }
            if (connections.nextCursor != null) {
                item { LoadMoreButton(connections.loadingMore, connections.moreError, onMoreConnections) }
            }
        }
        item { SectionTitle(stringResource(R.string.debug_history)) }
        loaded(history, "load the history", nav, onRefresh) { revisions ->
            items(revisions.size) { index ->
                val revision = revisions[index]
                DebugCard {
                    Disclosure(stringResource(R.string.debug_revision_n, numberText(revision.revision))) { Body(revision.plainText) }
                    Secondary(instantText(revision.createdAt))
                }
            }
        }
    }
}

/** Text as it reads, or exactly as it is kept. */
@Composable
internal fun ReadableOrRaw(raw: Boolean, onRaw: (Boolean) -> Unit) = Choices(
    listOf(false to stringResource(R.string.debug_readable), true to stringResource(R.string.debug_raw_text)),
    raw,
    onRaw,
)

@Composable
private fun VerificationPill(verification: String) = when (verification) {
    "" -> Unit
    "verified" -> TonePill(stringResource(R.string.debug_verified), Tone.Good)
    "unverified" -> TonePill(stringResource(R.string.debug_unverified), Tone.Neutral)
    "rejected" -> TonePill(stringResource(R.string.debug_rejected), Tone.Bad)
    else -> TonePill(humanizeCode(verification), Tone.Neutral)
}

@Composable
private fun ConnectionsCard(title: String, connections: List<KnowledgeConnection>, nav: DebugNav) {
    DebugCard {
        Secondary(title)
        connections.forEach { connection ->
            val node = connection.node
            Fact(
                humanizeCode(connection.relationship),
                node.title?.takeIf { it.isNotBlank() } ?: node.id,
                onClick = connectionTarget(node, nav),
            )
        }
    }
}

private const val SOURCE_PREFIX = "source:"

/** What tapping a connected node opens: the document it stands for, or its own page. */
private fun connectionTarget(node: KnowledgeNodeRef, nav: DebugNav): (() -> Unit)? = when {
    node.kind == "source" && node.id.startsWith(SOURCE_PREFIX) -> ({ nav.openDocument(node.id.removePrefix(SOURCE_PREFIX)) })
    node.kind == TASK_KIND -> ({ nav.open(brainRoute(BRAIN_TASKS, node.id)) })
    knowledgeKinds.any { it.first == node.kind } -> ({ nav.open(brainRoute(BrainSection.Knowledge, node.id)) })
    else -> null
}

internal fun frontierTarget(nodeId: String, nav: DebugNav): () -> Unit =
    if (nodeId.startsWith(SOURCE_PREFIX)) ({ nav.openDocument(nodeId.removePrefix(SOURCE_PREFIX)) })
    else ({ nav.open(brainRoute(BrainSection.Knowledge, nodeId)) })

// --- Observations ---

@HiltViewModel
class BrainObservationsViewModel internal constructor(gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val _filter = MutableStateFlow<String?>("open")
    val filter: StateFlow<String?> = _filter.asStateFlow()
    private val pager = DebugPager(viewModelScope, BrainObservation::id) { cursor ->
        gateway.call { debug.brainObservations(_filter.value, cursor) }
    }
    val items = pager.state

    init {
        pager.reload()
    }

    fun setFilter(state: String?) {
        _filter.value = state
        pager.reload(clear = true)
    }

    fun refresh() = pager.reload()

    fun more() = pager.loadMore()
}

@Composable
internal fun BrainObservationsScreen(nav: DebugNav, vm: BrainObservationsViewModel = hiltViewModel()) {
    val items by vm.items.collectAsStateWithLifecycle()
    val filter by vm.filter.collectAsStateWithLifecycle()
    BrainObservationsContent(items, filter, nav, vm::setFilter, vm::refresh, vm::more)
}

@Composable
internal fun BrainObservationsContent(
    items: DebugList<BrainObservation>,
    filter: String?,
    nav: DebugNav,
    onFilter: (String?) -> Unit,
    onRefresh: () -> Unit,
    onMore: () -> Unit,
) {
    DebugListPage(
        stringResource(R.string.debug_observations),
        items,
        "load the observations",
        nav,
        onRefresh,
        onMore,
        key = BrainObservation::id,
        header = {
            item {
                Choices(
                    listOf<Pair<String?, String>>(
                        "open" to stringResource(R.string.debug_obs_open),
                        "shipped" to stringResource(R.string.debug_obs_shipped),
                        "dropped" to stringResource(R.string.debug_obs_dropped),
                        null to stringResource(R.string.debug_all_statuses),
                    ),
                    filter,
                    onFilter,
                )
            }
            item {
                DebugCard {
                    Link(stringResource(R.string.debug_morning_brief)) { nav.open(brainRoute(MORNING_BRIEF)) }
                    Link(stringResource(R.string.debug_would_push)) { nav.open(brainRoute(WOULD_PUSH)) }
                }
            }
        },
    ) { observation ->
        DebugCard(onClick = { nav.open(brainRoute(BrainSection.Observations, observation.id)) }) {
            CardTitle(observation.summary, chevron = true) { StatePill(observation.state) }
            Secondary(instantText(observation.createdAt))
        }
    }
}

@HiltViewModel
class BrainObservationViewModel internal constructor(gateway: DebugGateway, id: String) :
    DebugValueViewModel<BrainObservationDetail>({ gateway.call { debug.brainObservation(id) } }) {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())
}

@Composable
internal fun BrainObservationScreen(nav: DebugNav, vm: BrainObservationViewModel = hiltViewModel()) {
    val observation by vm.state.collectAsStateWithLifecycle()
    LoadOnce(observation, vm::refresh)
    BrainObservationContent(observation, nav, vm::refresh)
}

/** The top of the scale each of these judgements is made on. */
private const val CONSEQUENCE_LEVELS = 4
private const val TIMING_LEVELS = 3

@Composable
internal fun BrainObservationContent(load: DebugLoad<BrainObservationDetail>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_observations), load, "load this observation", nav, onRefresh) { detail ->
        val observation = detail.observation
        item {
            DebugCard {
                CardTitle(observation.summary) { StatePill(observation.state) }
                observation.closeReason?.takeIf { it.isNotBlank() }?.let { Fact(stringResource(R.string.debug_reason), humanizeCode(it)) }
                observation.why?.takeIf { it.isNotBlank() }?.let {
                    Secondary(stringResource(R.string.debug_why))
                    Body(it)
                }
                observation.scores?.let { scores ->
                    scores.consequence?.let { Fact(stringResource(R.string.debug_consequence), levelText(it, CONSEQUENCE_LEVELS)) }
                    scores.timing?.let { Fact(stringResource(R.string.debug_timing), levelText(it, TIMING_LEVELS)) }
                    scores.alreadyKnown?.let { Fact(stringResource(R.string.debug_already_known), percentText(it)) }
                }
                observation.relevantUntil?.let { Fact(stringResource(R.string.debug_relevant_until), instantText(it)) }
                Fact(stringResource(R.string.debug_created), instantText(observation.createdAt))
            }
        }
        if (detail.relatedLoops.isNotEmpty()) {
            item {
                DebugCard {
                    Secondary(stringResource(R.string.debug_related_loops))
                    detail.relatedLoops.forEach { loop ->
                        // A task that no longer exists comes back without a title.
                        val open: (() -> Unit)? = loop.title?.let { { nav.open(brainRoute(BRAIN_TASKS, loop.id)) } }
                        Fact(stateText(loop.state.orEmpty()), loop.title ?: loop.id, onClick = open)
                    }
                }
            }
        }
        if (detail.decisions.isNotEmpty()) {
            item { SectionTitle(stringResource(R.string.debug_decisions)) }
            items(detail.decisions.size) { DebugCard { DecisionBody(detail.decisions[it], nav) } }
        }
    }
}

@Composable
private fun levelText(level: Double, top: Int): String =
    stringResource(R.string.debug_of_limit, decimalText(level), numberText(top))

// --- Decisions ---

@HiltViewModel
class BrainDecisionsViewModel internal constructor(gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val pager = DebugPager(viewModelScope, BrainDecision::id) { cursor -> gateway.call { debug.knowledgeDecisions(cursor) } }
    val items = pager.state

    init {
        pager.reload()
    }

    fun refresh() = pager.reload()

    fun more() = pager.loadMore()
}

@Composable
internal fun BrainDecisionsScreen(nav: DebugNav, vm: BrainDecisionsViewModel = hiltViewModel()) {
    val items by vm.items.collectAsStateWithLifecycle()
    BrainDecisionsContent(items, nav, vm::refresh, vm::more)
}

@Composable
internal fun BrainDecisionsContent(items: DebugList<BrainDecision>, nav: DebugNav, onRefresh: () -> Unit, onMore: () -> Unit) {
    DebugListPage(stringResource(R.string.debug_decisions), items, "load the decisions", nav, onRefresh, onMore, key = BrainDecision::id) {
        DecisionCard(it, nav)
    }
}

@HiltViewModel
class BrainDecisionViewModel internal constructor(gateway: DebugGateway, id: String) :
    DebugValueViewModel<BrainDecision>({ gateway.call { debug.knowledgeDecision(id) } }) {
    @Inject constructor(session: SessionManager, saved: SavedStateHandle) :
        this(SessionDebugGateway(session), saved.get<String>("id").orEmpty())
}

@Composable
internal fun BrainDecisionScreen(nav: DebugNav, vm: BrainDecisionViewModel = hiltViewModel()) {
    val decision by vm.state.collectAsStateWithLifecycle()
    LoadOnce(decision, vm::refresh)
    BrainDecisionContent(decision, nav, vm::refresh)
}

@Composable
internal fun BrainDecisionContent(load: DebugLoad<BrainDecision>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_decisions), load, "load this decision", nav, onRefresh) { decision ->
        item { DebugCard { DecisionBody(decision, nav) } }
        decision.runId?.let { run ->
            item { DebugCard { Link(stringResource(R.string.debug_runs)) { nav.open(brainRoute(BrainSection.Runs, run)) } } }
        }
    }
}
