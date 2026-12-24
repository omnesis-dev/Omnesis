// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.RadioButtonUnchecked
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.MergeCandidate
import dev.omnesis.android.transport.dto.MergeCandidateCounts
import dev.omnesis.android.transport.dto.MergeCandidatesResponse
import dev.omnesis.android.transport.dto.MergeDecisionInspection
import dev.omnesis.android.transport.dto.MergeRulePerson
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.ui.common.CursorPagingState
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSearchField
import dev.omnesis.android.ui.common.ListPagingFooter
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.isReloading
import java.text.NumberFormat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Which suggestions the page lists: those waiting for the owner, or those they dismissed. */
enum class MergeCandidateStatus(@StringRes val label: Int, val wire: String) {
    PENDING(R.string.merge_status_pending, "pending"),
    DENIED(R.string.merge_status_dismissed, "denied"),
}

/** People Omnesis found who may be the same person, one group of rows per suggestion. */
@Composable
fun MergeCandidatesScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenPerson: (id: String, name: String?) -> Unit = { _, _ -> },
    vm: MergeCandidatesViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val status by vm.status.collectAsStateWithLifecycle()
    val query by vm.query.collectAsStateWithLifecycle()
    val paging by vm.paging.collectAsStateWithLifecycle()
    MergeCandidatesContent(
        state = state,
        status = status,
        onStatusChange = vm::setStatus,
        onBack = onBack,
        onRetry = vm::load,
        onRefresh = vm::load,
        onOpenSettings = onOpenSettings,
        iconFor = vm::iconFor,
        onMerge = vm::merge,
        onDismiss = vm::dismiss,
        query = query,
        onQueryChange = vm::onQueryChange,
        paging = paging,
        onLoadMore = vm::loadMore,
        onOpenPerson = onOpenPerson,
        loadDecision = vm::decision,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MergeCandidatesContent(
    state: Loadable<MergeCandidatesResponse>,
    status: MergeCandidateStatus = MergeCandidateStatus.PENDING,
    onStatusChange: (MergeCandidateStatus) -> Unit = {},
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onRefresh: () -> Unit = onRetry,
    onOpenSettings: () -> Unit = {},
    iconFor: (String) -> SourceIconModel = { SourceIconModel() },
    /** Throws when the gateway refused, which the suggestion then says. */
    onMerge: suspend (List<String>) -> Unit = {},
    onDismiss: suspend (List<String>) -> Unit = {},
    query: String = "",
    onQueryChange: (String) -> Unit = {},
    paging: CursorPagingState = CursorPagingState(),
    onLoadMore: () -> Unit = {},
    onOpenPerson: (id: String, name: String?) -> Unit = { _, _ -> },
    loadDecision: suspend (String) -> MergeDecisionInspection = { MergeDecisionInspection() },
    initialAnswers: Map<String, SuggestionAnswer> = emptyMap(),
) {
    val c = OmTheme.colors
    // What the owner ticked or unticked, by suggestion and person. The rest follow what Omnesis thinks.
    var choices by rememberSaveable { mutableStateOf<Map<String, Map<String, Boolean>>>(emptyMap()) }
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.access_action_back), tint = c.textPrimary)
                    }
                },
                title = {
                    Text(stringResource(R.string.merge_candidates_title), style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                    containerColor = c.bgPrimary,
                    scrolledContainerColor = c.bgPrimary,
                ),
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize().background(c.bgPrimary)) {
            when (state) {
                Loadable.Loading -> LoadingView(style = LoadingStyle.People)
                is Loadable.Error -> GatewayErrorView(
                    context = "load possible duplicates",
                    error = state.throwable,
                    onRetry = onRetry,
                    onOpenSettings = onOpenSettings,
                )
                is Loadable.Content -> {
                    PullToRefresh(refreshing = state.isReloading, onRefresh = onRefresh) {
                        MergeCandidatesList(
                            page = state.value,
                            status = status,
                            onStatusChange = onStatusChange,
                            onMerge = onMerge,
                            onDismiss = onDismiss,
                            query = query,
                            onQueryChange = onQueryChange,
                            paging = paging,
                            onLoadMore = onLoadMore,
                            onOpenPerson = onOpenPerson,
                            loadDecision = loadDecision,
                            initialAnswers = initialAnswers,
                            choices = choices,
                            onChoose = { id, chosen -> choices = if (chosen.isEmpty()) choices - id else choices + (id to chosen) },
                        )
                    }
                }
            }
        }
    }
}

/** How the owner's answer to a suggestion went: settled, or refused and why. */
sealed interface SuggestionAnswer {
    /** Settled on this visit, and where on the page it stood once the gateway stops listing it. */
    data class Settled(val position: Int, val text: String) : SuggestionAnswer
    data class Refused(val why: String) : SuggestionAnswer
}

private sealed interface SuggestionEntry {
    val id: String

    data class Open(val cluster: MergeCandidateCluster) : SuggestionEntry {
        override val id get() = cluster.id
    }

    data class Settled(override val id: String, val text: String) : SuggestionEntry
}

/**
 * The suggestions over one loaded page. How a suggestion went, or why it did not go through, shows where the
 * suggestion stood, so the owner never has to look for it.
 */
@Composable
private fun MergeCandidatesList(
    page: MergeCandidatesResponse,
    status: MergeCandidateStatus,
    onStatusChange: (MergeCandidateStatus) -> Unit,
    onMerge: suspend (List<String>) -> Unit,
    onDismiss: suspend (List<String>) -> Unit,
    query: String,
    onQueryChange: (String) -> Unit,
    paging: CursorPagingState,
    onLoadMore: () -> Unit,
    onOpenPerson: (id: String, name: String?) -> Unit,
    loadDecision: suspend (String) -> MergeDecisionInspection,
    initialAnswers: Map<String, SuggestionAnswer>,
    choices: Map<String, Map<String, Boolean>>,
    onChoose: (String, Map<String, Boolean>) -> Unit,
) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val scope = rememberCoroutineScope()
    val isPending = status == MergeCandidateStatus.PENDING
    val busy = remember { mutableStateListOf<String>() }
    val answers = remember { mutableStateMapOf<String, SuggestionAnswer>().apply { putAll(initialAnswers) } }
    val folded = remember { mutableStateListOf<String>() }
    var dismissing by remember { mutableStateOf<MergeCandidateCluster?>(null) }
    val listState = rememberLazyListState()

    val q = query.trim().lowercase()
    val entries: List<SuggestionEntry> = buildList {
        MergeCandidateCluster.build(page.items, dropSingletons = isPending)
            .filterNot { isPending && answers[it.id] is SuggestionAnswer.Settled }
            .filter { cluster -> q.isEmpty() || cluster.words().contains(q) }
            .forEach { add(SuggestionEntry.Open(it)) }
        if (isPending) {
            answers.entries.mapNotNull { (id, answer) -> (answer as? SuggestionAnswer.Settled)?.let { id to it } }
                .sortedBy { it.second.position }
                .forEach { (id, settled) -> add(settled.position.coerceAtMost(size), SuggestionEntry.Settled(id, settled.text)) }
        }
    }

    fun answer(cluster: MergeCandidateCluster, saying: String, send: suspend () -> Unit) {
        val position = entries.indexOfFirst { it.id == cluster.id }.coerceAtLeast(0)
        busy.add(cluster.id)
        answers.remove(cluster.id)
        scope.launch {
            answers[cluster.id] = try {
                send()
                onChoose(cluster.id, emptyMap())
                SuggestionAnswer.Settled(position, saying)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: GatewayException.NotFound) {
                SuggestionAnswer.Refused(resources.getString(R.string.merge_candidate_gone))
            } catch (error: Exception) {
                SuggestionAnswer.Refused(resources.peopleActionError(error))
            } finally {
                busy.remove(cluster.id)
            }
        }
    }

    LazyColumn(
        Modifier.fillMaxSize(),
        state = listState,
        contentPadding = PaddingValues(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.lg),
    ) {
        item("controls") {
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
                if (isPending) {
                    Text(stringResource(R.string.merge_candidates_hint), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
                }
                GroupedSearchField(query, stringResource(R.string.merge_search_people), onQueryChange)
                MergeSegmented(
                    options = MergeCandidateStatus.entries.map {
                        val count = if (it == MergeCandidateStatus.PENDING) page.counts.pending else page.counts.denied
                        "${stringResource(it.label)} (${NumberFormat.getIntegerInstance().format(count)})"
                    },
                    selectedIndex = status.ordinal,
                    onSelect = { onStatusChange(MergeCandidateStatus.entries[it]) },
                )
            }
        }
        if (entries.isEmpty()) {
            item("empty") {
                if (q.isNotEmpty()) MergeEmpty(null, stringResource(R.string.merge_nobody_matches))
                else if (isPending) {
                    MergeEmpty(stringResource(R.string.merge_candidates_none), stringResource(R.string.merge_candidates_none_body))
                } else {
                    MergeEmpty(stringResource(R.string.merge_dismissed_none), stringResource(R.string.merge_dismissed_none_body))
                }
            }
        }
        items(entries, key = { it.id }) { entry ->
            when (entry) {
                is SuggestionEntry.Settled -> RowGroup { outcome(entry.text, failed = false) }
                is SuggestionEntry.Open -> {
                    val cluster = entry.cluster
                    val chosen = choices[cluster.id].orEmpty()
                    val ids = cluster.members.map { it.id }.filter { chosen[it] ?: cluster.startsTicked }
                    Suggestion(
                        cluster = cluster,
                        ticked = if (isPending) ids.toSet() else null,
                        busy = cluster.id in busy,
                        open = cluster.id !in folded,
                        refused = (answers[cluster.id] as? SuggestionAnswer.Refused)?.why,
                        onFold = { if (!folded.remove(cluster.id)) folded.add(cluster.id) },
                        onTick = { id -> onChoose(cluster.id, chosen + (id to (id !in ids))) },
                        onTickAll = { all -> onChoose(cluster.id, cluster.members.associate { it.id to all }) },
                        onMerge = {
                            answer(cluster, resources.getString(R.string.merge_candidate_merged, ids.size)) { onMerge(ids) }
                        },
                        onDismiss = { dismissing = cluster },
                        onOpenPerson = onOpenPerson,
                        loadDecision = loadDecision,
                    )
                }
            }
        }
        item("paging") {
            ListPagingFooter(
                listState = listState,
                boundaryKey = "paging",
                paging = paging,
                onLoadMore = onLoadMore,
                loadAction = "more possible duplicates",
            )
        }
    }

    dismissing?.let { cluster ->
        MergeConfirmDialog(
            title = stringResource(R.string.merge_dismiss_title),
            body = stringResource(R.string.merge_dismiss_body),
            confirm = stringResource(R.string.merge_dismiss_confirm),
            onDismiss = { dismissing = null },
            onConfirm = {
                dismissing = null
                answer(cluster, resources.getString(R.string.merge_candidate_dismissed)) { onDismiss(cluster.candidateIds) }
            },
        )
    }
}

/** One suggestion: who it is about, what Omnesis thinks, and the two answers. [ticked] is null once it is dismissed. */
@Composable
private fun Suggestion(
    cluster: MergeCandidateCluster,
    ticked: Set<String>?,
    busy: Boolean,
    open: Boolean,
    refused: String?,
    onFold: () -> Unit,
    onTick: (String) -> Unit,
    onTickAll: (Boolean) -> Unit,
    onMerge: () -> Unit,
    onDismiss: () -> Unit,
    onOpenPerson: (id: String, name: String?) -> Unit,
    loadDecision: suspend (String) -> MergeDecisionInspection,
) {
    val details = stringResource(R.string.watch_technical)
    val merge = if ((ticked?.size ?: 0) < 2) stringResource(R.string.merge_do) else stringResource(R.string.merge_do_people, ticked!!.size)
    val notSame = stringResource(R.string.merge_not_same)
    val shown = remember(cluster.id) { mutableStateListOf<String>() }
    RowGroup {
        row { SuggestionHeading(cluster, ticked, busy, open, onFold, onTickAll) }
        if (!open) return@RowGroup
        cluster.members.forEach { member ->
            row(hasIcon = ticked != null) {
                MemberRow(member, ticked?.contains(member.id), enabled = !busy, onTick = { onTick(member.id) }) {
                    onOpenPerson(member.id, member.canonicalName)
                }
            }
        }
        cluster.opinions.forEach { opinion ->
            row { MergeOpinionRow(opinion, showPair = cluster.candidateIds.size > 1) }
            opinion.judgement?.let { judgement ->
                details(details, judgement.id in shown, icon = null) {
                    if (!shown.remove(judgement.id)) shown.add(judgement.id)
                }
                if (judgement.id in shown) row { GroupedContent { MergeJudgementDetails(judgement, loadDecision) } }
            }
        }
        refused?.let { outcome(it, failed = true) }
        if (ticked != null) {
            action(merge, enabled = !busy && ticked.size >= 2, running = busy, modifier = Modifier.testTag("merge-candidate-merge"), onClick = onMerge)
            action(notSame, danger = true, enabled = !busy, modifier = Modifier.testTag("merge-candidate-dismiss"), onClick = onDismiss)
        }
    }
}

@Composable
private fun SuggestionHeading(
    cluster: MergeCandidateCluster,
    ticked: Set<String>?,
    busy: Boolean,
    open: Boolean,
    onFold: () -> Unit,
    onTickAll: (Boolean) -> Unit,
) {
    val c = OmTheme.colors
    val state = stringResource(if (open) R.string.merge_expanded else R.string.merge_collapsed)
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onFold).semantics { stateDescription = state }
            .heightIn(min = 56.dp).padding(start = OmSpacing.lg, end = OmSpacing.lg, top = OmSpacing.sm, bottom = OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(cluster.title, style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
            ticked?.let {
                Text(
                    stringResource(R.string.merge_ticked_of, it.size, cluster.members.size),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
        }
        if (ticked != null && open && cluster.members.size > 2) {
            val all = ticked.size == cluster.members.size
            TextButton(onClick = { onTickAll(!all) }, enabled = !busy) {
                Text(stringResource(if (all) R.string.merge_untick_all else R.string.merge_tick_all), color = c.accent)
            }
        }
        Icon(
            Icons.Outlined.KeyboardArrowDown,
            contentDescription = null,
            tint = c.textMuted,
            modifier = Modifier.size(20.dp).rotate(if (open) 180f else 0f),
        )
    }
}

/** One person of a suggestion. The row ticks them; the mark at its end opens them. */
@Composable
private fun MemberRow(member: MergeRulePerson, ticked: Boolean?, enabled: Boolean, onTick: () -> Unit, onOpen: () -> Unit) {
    val c = OmTheme.colors
    val name = member.canonicalName.ifBlank { stringResource(R.string.person_no_name) }
    val identifiers = mergeIdentifiers(member)
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (ticked == null) Modifier.clickable(role = Role.Button, onClick = onOpen)
                else Modifier.toggleable(ticked, enabled, Role.Checkbox) { onTick() },
            )
            .heightIn(min = 56.dp)
            .padding(start = OmSpacing.lg, end = OmSpacing.xs, top = OmSpacing.md, bottom = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        ticked?.let { MergeTick(it) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            identifiers.take(SHOWN_IDENTIFIERS).forEach {
                Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            }
            if (identifiers.size > SHOWN_IDENTIFIERS) {
                Text(
                    stringResource(R.string.merge_identifiers_more, identifiers.size - SHOWN_IDENTIFIERS),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
        }
        IconButton(onClick = onOpen) {
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = stringResource(R.string.merge_open_person, name),
                tint = c.textMuted,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

private const val SHOWN_IDENTIFIERS = 3

/** The tick of a row whose whole width toggles it. */
@Composable
internal fun MergeTick(ticked: Boolean) {
    val c = OmTheme.colors
    Icon(
        if (ticked) Icons.Filled.CheckCircle else Icons.Outlined.RadioButtonUnchecked,
        contentDescription = null,
        tint = if (ticked) c.accent else c.textMuted,
        modifier = Modifier.size(22.dp),
    )
}

/** What the merge pages say when there is nothing to list. */
@Composable
internal fun MergeEmpty(title: String?, body: String) {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxWidth().padding(vertical = OmSpacing.xl, horizontal = OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        title?.let { Text(it, style = MaterialTheme.typography.titleMedium, color = c.textPrimary, textAlign = TextAlign.Center) }
        Text(body, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary, textAlign = TextAlign.Center)
    }
}

// --- One suggestion --------------------------------------------------------

/**
 * One suggestion: the people it would merge, each once, and the ids of the pairs behind it, which dismissing it needs.
 * Built from the flat list of pairs, in the gateway's order.
 */
data class MergeCandidateCluster(
    val id: String,
    val members: List<MergeRulePerson>,
    val candidateIds: List<String>,
    /** What the assistant and the automatic check made of the pairs, for those either has looked at. */
    val opinions: List<MergeOpinion> = emptyList(),
) {
    /** Whether everybody starts ticked, or nobody does because some opinion is not that they are the same person. */
    val startsTicked: Boolean get() = opinions.all { it.stance == MergeStance.SAME }

    /** A name-like member's name for the card title; falls back to any member. */
    val title: String
        get() {
            val named = members.firstOrNull { it.canonicalName.contains(" ") && !it.canonicalName.contains("@") }
            return named?.canonicalName ?: members.firstOrNull()?.canonicalName?.ifBlank { null } ?: "Unknown"
        }

    /** Everything a search looks in. */
    fun words(): String = (listOf(title) + members.map { it.canonicalName } + members.flatMap { m -> m.aliases.orEmpty().map { it.alias } })
        .joinToString(" ").lowercase()

    companion object {
        fun build(candidates: List<MergeCandidate>, dropSingletons: Boolean = true): List<MergeCandidateCluster> {
            val order = mutableListOf<String>()
            val memberOrder = mutableMapOf<String, MutableList<String>>()
            val members = mutableMapOf<String, MutableMap<String, MergeRulePerson>>()
            val candidateIds = mutableMapOf<String, MutableList<String>>()
            val opinions = mutableMapOf<String, MutableList<MergeOpinion>>()
            for (cand in candidates) {
                val cid = cand.clusterId ?: cand.id
                if (cid !in members) {
                    order.add(cid)
                    memberOrder[cid] = mutableListOf()
                    members[cid] = mutableMapOf()
                    candidateIds[cid] = mutableListOf()
                }
                candidateIds[cid]!!.add(cand.id)
                mergeOpinion(cand)?.let { opinions.getOrPut(cid) { mutableListOf() }.add(it) }
                for (p in cand.resolvedSideA + cand.resolvedSideB) {
                    if (p.id !in members[cid]!!) {
                        memberOrder[cid]!!.add(p.id)
                        members[cid]!![p.id] = p
                    }
                }
            }
            return order.map { cid ->
                MergeCandidateCluster(
                    id = cid,
                    members = memberOrder[cid]!!.mapNotNull { members[cid]!![it] },
                    candidateIds = candidateIds[cid]!!,
                    opinions = opinions[cid].orEmpty(),
                )
                // In the pending queue a single-identity cluster has nothing to
                // merge (both sides resolved to the same person, e.g. already
                // merged) — drop it. The accepted/denied views are read-only
                // audits, so they keep the collapsed singletons.
            }.filter { if (dropSingletons) it.members.size >= 2 else it.members.isNotEmpty() }
        }
    }
}

// --- Previews --------------------------------------------------------------

private val previewIconFor: (String) -> SourceIconModel = { id -> SourceIconModel(fallbackInitial = id.take(1).uppercase()) }

private fun sampleCandidates() = listOf(
    MergeCandidate(
        id = "cand-1",
        clusterId = "cl-maya",
        resolvedSideA = listOf(
            MergeRulePerson(
                "p-maya", "Maya Reeves",
                aliases = listOf(
                    MergeRuleSide("email", "maya.reeves@example.com"),
                    MergeRuleSide("phone", "+1 (555) 010-0142"),
                    MergeRuleSide("name", "Maya Reeves"),
                ),
                sourceIds = listOf("gmail:a", "notes:c"),
            ),
        ),
        resolvedSideB = listOf(
            MergeRulePerson(
                "p-maya-chat", "Maya",
                aliases = listOf(
                    MergeRuleSide("email", "maya.r.chat@example.com"),
                    MergeRuleSide("phone", "+1 (555) 010-0143"),
                    MergeRuleSide("lid", "88120104412233"),
                    MergeRuleSide("lid", "77001920104998"),
                    MergeRuleSide("name", "Maya"),
                ),
                sourceIds = listOf("messages:e"),
            ),
        ),
    ),
    MergeCandidate(
        id = "cand-2",
        clusterId = "cl-david",
        resolvedSideA = listOf(
            MergeRulePerson(
                "p-david", "David Lin",
                aliases = listOf(MergeRuleSide("email", "david.lin@example.com"), MergeRuleSide("name", "David Lin")),
                sourceIds = listOf("gmail:a"),
            ),
        ),
        resolvedSideB = listOf(
            MergeRulePerson(
                "p-david-work", "d.lin",
                aliases = listOf(MergeRuleSide("email", "d.lin@stellarsound.example.com"), MergeRuleSide("name", "d.lin")),
                sourceIds = listOf("imap:w"),
            ),
        ),
    ),
)

private fun samplePage() = MergeCandidatesResponse(
    items = sampleCandidates(),
    counts = MergeCandidateCounts(pending = 14, accepted = 12, denied = 4),
)

@Preview(name = "Possible duplicates · content · dark")
@Composable
private fun MergeCandidatesPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        MergeCandidatesContent(state = Loadable.Content(samplePage()), onBack = {}, onRetry = {}, iconFor = previewIconFor)
    }
}

@Preview(name = "Possible duplicates · content · light")
@Composable
private fun MergeCandidatesPreviewLight() {
    OmnesisTheme(darkTheme = false) {
        MergeCandidatesContent(state = Loadable.Content(samplePage()), onBack = {}, onRetry = {}, iconFor = previewIconFor)
    }
}

@Preview(name = "Possible duplicates · empty · dark")
@Composable
private fun MergeCandidatesEmptyPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        MergeCandidatesContent(
            state = Loadable.Content(MergeCandidatesResponse(counts = MergeCandidateCounts(pending = 0, accepted = 12, denied = 4))),
            onBack = {}, onRetry = {}, iconFor = previewIconFor,
        )
    }
}
