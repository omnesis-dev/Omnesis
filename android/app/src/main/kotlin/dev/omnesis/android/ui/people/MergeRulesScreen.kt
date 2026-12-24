// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.MergeDecisionInspection
import dev.omnesis.android.transport.dto.MergeJudgement
import dev.omnesis.android.transport.dto.MergeRule
import dev.omnesis.android.transport.dto.MergeRuleGroup
import dev.omnesis.android.transport.dto.MergeRulePerson
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.ui.common.CursorPagingState
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.ListPagingFooter
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.countedHeading
import dev.omnesis.android.ui.common.isReloading

/**
 * Everyone Omnesis shows as one person because two or more were merged. A row opens what was merged into that person;
 * ticking rows offers to undo several at once.
 */
@Composable
fun MergeRulesScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenPerson: (id: String, name: String?) -> Unit = { _, _ -> },
    vm: MergeRulesViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val paging by vm.paging.collectAsStateWithLifecycle()
    val query by vm.query.collectAsStateWithLifecycle()
    val filter by vm.filter.collectAsStateWithLifecycle()
    val undo by vm.undo.collectAsStateWithLifecycle()
    MergeRulesContent(
        state = state,
        paging = paging,
        query = query,
        filter = filter,
        onQueryChange = vm::onQueryChange,
        onFilterChange = vm::onFilterChange,
        onLoadMore = vm::loadMore,
        onBack = onBack,
        onRetry = vm::load,
        onRefresh = vm::load,
        onOpenSettings = onOpenSettings,
        iconFor = vm::iconFor,
        undo = undo,
        actions = MergeRulesActions(
            onOpenPerson = onOpenPerson,
            onUndo = vm::undo,
            loadDecision = vm::decision,
        ),
    )
}

/** What the merged people pages can do; the defaults do nothing, for previews. */
data class MergeRulesActions(
    val onOpenPerson: (id: String, name: String?) -> Unit = { _, _ -> },
    val onUndo: (List<MergeIdentity>) -> Unit = {},
    val loadDecision: suspend (String) -> MergeDecisionInspection = { MergeDecisionInspection() },
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MergeRulesContent(
    state: Loadable<List<MergeIdentity>>,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onRefresh: () -> Unit = onRetry,
    onOpenSettings: () -> Unit = {},
    iconFor: (String) -> SourceIconModel = { SourceIconModel() },
    paging: CursorPagingState = CursorPagingState(),
    query: String = "",
    filter: MergeTriggerFilter = MergeTriggerFilter.ALL,
    onQueryChange: (String) -> Unit = {},
    onFilterChange: (MergeTriggerFilter) -> Unit = {},
    onLoadMore: () -> Unit = {},
    undo: MergeUndoState = MergeUndoState(),
    actions: MergeRulesActions = MergeRulesActions(),
    initialSelection: Set<String> = emptySet(),
    initiallyOpen: String? = null,
) {
    val c = OmTheme.colors
    var openId by rememberSaveable { mutableStateOf(initiallyOpen) }
    var confirming by remember { mutableStateOf<List<MergeIdentity>>(emptyList()) }
    // An undone merge leaves the list, which takes its page back to it.
    val opened = (state as? Loadable.Content)?.value?.firstOrNull { it.id == openId }
    val back = { if (opened != null) openId = null else onBack() }
    BackHandler(enabled = opened != null, onBack = back)
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = back) {
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = stringResource(R.string.access_action_back),
                            tint = c.textPrimary,
                        )
                    }
                },
                title = {
                    Text(
                        stringResource(if (opened == null) R.string.merge_rules_title else R.string.merge_rule_title),
                        style = MaterialTheme.typography.titleMedium,
                        color = c.textPrimary,
                    )
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                    containerColor = c.bgPrimary,
                    scrolledContainerColor = c.bgPrimary,
                ),
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize().background(c.bgPrimary)) {
            when {
                opened != null -> MergedPersonPage(opened, iconFor, undo, actions, onUndo = { confirming = listOf(opened) })
                state is Loadable.Loading -> LoadingView()
                state is Loadable.Error -> GatewayErrorView(
                    context = "load merged people",
                    error = state.throwable,
                    onRetry = onRetry,
                    onOpenSettings = onOpenSettings,
                )
                state is Loadable.Content -> PullToRefresh(refreshing = state.isReloading, onRefresh = onRefresh) {
                    MergedPeopleList(
                        identities = state.value,
                        query = query,
                        filter = filter,
                        paging = paging,
                        onQueryChange = onQueryChange,
                        onFilterChange = onFilterChange,
                        onLoadMore = onLoadMore,
                        undo = undo,
                        initialSelection = initialSelection,
                        onOpen = { openId = it.id },
                        onUndo = { confirming = it },
                    )
                }
            }
        }
    }

    if (confirming.isNotEmpty()) {
        MergeConfirmDialog(
            title = stringResource(R.string.merge_undo_title),
            body = if (confirming.size == 1) stringResource(R.string.merge_undo_one_body)
            else stringResource(R.string.merge_undo_several_body, confirming.size),
            confirm = stringResource(R.string.merge_undo),
            onDismiss = { confirming = emptyList() },
            onConfirm = {
                actions.onUndo(confirming)
                confirming = emptyList()
            },
        )
    }
}

@Composable
private fun MergedPeopleList(
    identities: List<MergeIdentity>,
    query: String,
    filter: MergeTriggerFilter,
    paging: CursorPagingState,
    onQueryChange: (String) -> Unit,
    onFilterChange: (MergeTriggerFilter) -> Unit,
    onLoadMore: () -> Unit,
    undo: MergeUndoState,
    initialSelection: Set<String>,
    onOpen: (MergeIdentity) -> Unit,
    onUndo: (List<MergeIdentity>) -> Unit,
) {
    val c = OmTheme.colors
    var selectedIds by remember { mutableStateOf(initialSelection) }
    // Only merges still on screen count: one undone or filtered away must not be acted on unseen.
    val selected = identities.filter { it.id in selectedIds }
    val listState = rememberLazyListState()
    val nothing = identities.isEmpty() && query.isBlank() && filter == MergeTriggerFilter.ALL && !paging.countIsPartial

    LazyColumn(
        Modifier.fillMaxSize(),
        state = listState,
        contentPadding = PaddingValues(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.lg),
    ) {
        if (nothing) {
            item("nothing") { MergeEmpty(stringResource(R.string.merge_rules_none), stringResource(R.string.merge_rules_none_body)) }
            return@LazyColumn
        }
        item("controls") {
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
                Text(stringResource(R.string.merge_rules_hint), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
                MergeSearchField(query, onQueryChange, stringResource(R.string.merge_search_people))
                MergeSegmented(
                    options = MergeTriggerFilter.entries.map { stringResource(it.label) },
                    selectedIndex = filter.ordinal,
                    onSelect = { onFilterChange(MergeTriggerFilter.entries[it]) },
                )
            }
        }
        if (identities.isEmpty()) {
            item("nomatch") { MergeEmpty(null, stringResource(R.string.merge_nobody_matches)) }
        } else {
            item("people") {
                MergedPeopleHeading(
                    identities, paging.countIsPartial,
                    all = selected.size == identities.size,
                    enabled = !undo.busy,
                ) { all -> selectedIds = if (all) identities.map { it.id }.toSet() else emptySet() }
                RowGroup {
                    identities.forEach { identity ->
                        row(hasIcon = true) {
                            MergedPersonRow(
                                identity,
                                ticked = identity.id in selectedIds,
                                enabled = !undo.busy,
                                onTick = { on -> selectedIds = if (on) selectedIds + identity.id else selectedIds - identity.id },
                                onOpen = { onOpen(identity) },
                            )
                        }
                    }
                }
            }
        }
        item("paging") {
            ListPagingFooter(
                listState = listState,
                boundaryKey = "paging",
                paging = paging,
                onLoadMore = onLoadMore,
                loadAction = "more merged people",
            )
        }
        if (selected.isNotEmpty() || undo.busy || undo.error != null) {
            item("undo") {
                val title = if (selected.size == 1) stringResource(R.string.merge_undo_selected)
                else stringResource(R.string.merge_undo_selected_many, selected.size)
                val error = undo.error?.let { peopleActionError(it) }
                RowGroup {
                    error?.let { outcome(it, failed = true) }
                    if (selected.isNotEmpty() || undo.busy) {
                        action(title, danger = true, running = undo.busy, modifier = Modifier.testTag("merge-undo-selected")) { onUndo(selected) }
                    }
                }
            }
        }
    }
}

@Composable
private fun MergedPeopleHeading(identities: List<MergeIdentity>, partial: Boolean, all: Boolean, enabled: Boolean, onSelectAll: (Boolean) -> Unit) {
    val c = OmTheme.colors
    val count = mergeCount(identities.sumOf { it.sources.size })
    Row(
        Modifier.fillMaxWidth().padding(start = OmSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            // Further pages may hold more, so the count says what it covers.
            if (partial) stringResource(R.string.merge_count_so_far, count) else count,
            style = MaterialTheme.typography.titleSmall,
            color = c.textSecondary,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = { onSelectAll(!all) }, enabled = enabled) {
            Text(stringResource(if (all) R.string.merge_select_none else R.string.merge_select_all), color = c.accent)
        }
    }
}

@Composable
private fun mergeCount(count: Int): String =
    if (count == 1) stringResource(R.string.merge_count_one) else stringResource(R.string.merge_count_many, count)

@Composable
private fun MergedPersonRow(identity: MergeIdentity, ticked: Boolean, enabled: Boolean, onTick: (Boolean) -> Unit, onOpen: () -> Unit) {
    val c = OmTheme.colors
    val select = stringResource(R.string.merge_select_identity, identity.name)
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.fillMaxHeight()
                .toggleable(ticked, enabled, Role.Checkbox, onTick)
                .semantics { contentDescription = select }
                .padding(start = OmSpacing.lg, end = OmSpacing.md),
            contentAlignment = Alignment.Center,
        ) { MergeTick(ticked) }
        Row(
            Modifier.weight(1f)
                .clickable(role = Role.Button, onClick = onOpen)
                .heightIn(min = 64.dp)
                .padding(end = OmSpacing.lg, top = OmSpacing.md, bottom = OmSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(identity.name, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
                identity.canonicalEmail?.takeIf { it != identity.name }?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                }
                Text(
                    listOfNotNull(mergeCount(identity.sources.size), identity.latest?.let { personRelativeTime(it) }).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
            }
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = c.textMuted,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

/** One merged person: who was merged into them, why, and the way to split them again. */
@Composable
private fun MergedPersonPage(
    identity: MergeIdentity,
    iconFor: (String) -> SourceIconModel,
    undo: MergeUndoState,
    actions: MergeRulesActions,
    onUndo: () -> Unit,
) {
    val open = remember(identity.id) { mutableStateListOf<String>() }
    val view = stringResource(R.string.merge_view_person, identity.name)
    val decided = stringResource(R.string.merge_how_decided)
    val undoTitle = stringResource(if (identity.sources.size == 1) R.string.merge_undo_this else R.string.merge_undo_these)
    val error = undo.error?.let { peopleActionError(it) }
    GroupedPage {
        PageHeader(identity.name, detail = identity.canonicalEmail?.takeIf { it != identity.name })
        identity.person?.let { person ->
            RowGroup { link(view, icon = Icons.Outlined.Person) { actions.onOpenPerson(person.id, identity.name) } }
        }
        RowGroup(header = countedHeading(stringResource(R.string.merge_into_this), identity.sources.size)) {
            identity.sources.forEach { source ->
                row { MergedSourceRow(source, iconFor, actions.onOpenPerson) }
                source.judgement?.let { judgement ->
                    details(decided, source.ruleId in open, icon = null) { if (!open.remove(source.ruleId)) open.add(source.ruleId) }
                    if (source.ruleId in open) {
                        row {
                            val people = stringResource(R.string.merge_pair, identity.name, source.name ?: source.alias)
                            GroupedContent { MergeJudgementDetails(judgement, people, loadDecision = actions.loadDecision) }
                        }
                    }
                }
            }
        }
        RowGroup {
            error?.let { outcome(it, failed = true) }
            action(undoTitle, danger = true, running = undo.busy, modifier = Modifier.testTag("merge-undo-this"), onClick = onUndo)
        }
    }
}

@Composable
private fun MergedSourceRow(source: MergeIdentity.Source, iconFor: (String) -> SourceIconModel, onOpenPerson: (String, String?) -> Unit) {
    val c = OmTheme.colors
    val personId = source.personId
    Row(
        Modifier.fillMaxWidth()
            .then(if (personId == null) Modifier else Modifier.clickable(role = Role.Button) { onOpenPerson(personId, source.name) })
            .heightIn(min = 56.dp)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(source.name ?: source.alias, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            if (source.name != null) Text(source.alias, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            source.reason?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
        }
        if (source.sourceIds.isNotEmpty()) PersonSourceStrip(sourceIds = source.sourceIds, iconFor = iconFor, max = 4, size = 16.dp)
        if (personId != null) {
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = c.textMuted,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

// --- Who merged them -------------------------------------------------------

enum class MergeTriggerFilter(@StringRes val label: Int, val kind: String?) {
    ALL(R.string.merge_by_all, null),
    USER(R.string.merge_by_you, "user"),
    SYSTEM(R.string.merge_by_omnesis, "system"),
}

// --- One merged person -----------------------------------------------------

/** One person and everyone merged into them. */
data class MergeIdentity(
    val id: String,
    val person: MergeRulePerson?,
    val name: String,
    val canonicalEmail: String?,
    val latest: String?,
    val kinds: Set<String>,
    val sources: List<Source>,
) {
    data class Source(
        val ruleId: String,
        /** Shared by every rule one cluster merge recorded, which are undone together. */
        val groupId: String?,
        val alias: String,
        val aliasType: String,
        val name: String?,
        val personId: String?,
        val sourceIds: List<String>,
        /**
         * Why the rule exists — user-entered, or the system tier's
         * (auto-approval / background-agent adjudication) rationale.
         */
        val reason: String?,
        val judgement: MergeJudgement? = null,
    )

    companion object {
        operator fun invoke(group: MergeRuleGroup): MergeIdentity = MergeIdentity(
            id = group.key,
            person = group.person,
            name = group.name,
            canonicalEmail = group.canonicalEmail,
            latest = group.latest,
            kinds = group.kinds.toSet(),
            sources = group.sources.map {
                Source(
                    ruleId = it.ruleId,
                    groupId = it.groupId,
                    alias = it.alias,
                    aliasType = it.aliasType,
                    name = it.name,
                    personId = it.personId,
                    sourceIds = it.sourceIds,
                    reason = it.reason,
                    judgement = it.judgement,
                )
            },
        )

        private fun bestEmail(person: MergeRulePerson?): String? =
            person?.aliases?.firstOrNull { it.aliasType == "email" }?.alias

        fun build(rules: List<MergeRule>, filter: MergeTriggerFilter, query: String): List<MergeIdentity> {
            val q = query.trim().lowercase()
            data class Acc(
                var person: MergeRulePerson?,
                var name: String,
                var canonicalEmail: String?,
                var latest: String?,
                val kinds: MutableSet<String>,
                val sources: MutableList<Source>,
            )
            val order = mutableListOf<String>()
            val byKey = mutableMapOf<String, Acc>()

            for (rule in rules) {
                if (filter.kind != null && rule.kind != filter.kind) continue

                val winnerIsA = rule.winnerSide == "a"
                val winner = (if (winnerIsA) rule.resolvedSideA else rule.resolvedSideB)?.firstOrNull()
                val loser = (if (winnerIsA) rule.resolvedSideB else rule.resolvedSideA)?.firstOrNull()
                val winnerSide = if (winnerIsA) rule.sideA else rule.sideB
                val loserSide = if (winnerIsA) rule.sideB else rule.sideA

                // Skip a rule already collapsed onto a single identity.
                if (winner != null && loser != null && winner.id == loser.id) continue

                if (q.isNotEmpty()) {
                    val hay = listOfNotNull(
                        winner?.canonicalName, loser?.canonicalName,
                        bestEmail(winner), loserSide.alias, winnerSide.alias,
                    ).joinToString(" ").lowercase()
                    if (!hay.contains(q)) continue
                }

                val key = winner?.id ?: "${winnerSide.aliasType}=${winnerSide.alias}"
                val displayName = winner?.canonicalName?.ifBlank { null }
                    ?: "${winnerSide.aliasType}=${winnerSide.alias}"
                val source = Source(
                    ruleId = rule.id,
                    groupId = rule.groupId,
                    alias = loserSide.alias,
                    aliasType = loserSide.aliasType,
                    name = loser?.canonicalName?.ifBlank { null },
                    personId = loser?.id,
                    sourceIds = loser?.sourceIds.orEmpty(),
                    reason = rule.reason?.ifBlank { null },
                )

                val acc = byKey[key]
                if (acc == null) {
                    order.add(key)
                    byKey[key] = Acc(
                        person = winner,
                        name = displayName,
                        canonicalEmail = bestEmail(winner),
                        latest = rule.createdAt,
                        kinds = mutableSetOf(rule.kind),
                        sources = mutableListOf(source),
                    )
                } else {
                    acc.sources.add(source)
                    acc.kinds.add(rule.kind)
                    val created = rule.createdAt
                    if (created != null && (acc.latest ?: "") < created) acc.latest = created
                }
                if (byKey[key]?.canonicalEmail == null && loserSide.aliasType == "email") {
                    byKey[key]?.canonicalEmail = loserSide.alias
                }
            }

            return order.mapNotNull { key ->
                byKey[key]?.let { acc ->
                    MergeIdentity(
                        key,
                        acc.person,
                        acc.name,
                        acc.canonicalEmail,
                        acc.latest,
                        acc.kinds,
                        acc.sources,
                    )
                }
            }
        }
    }
}

// --- Shared toolbar widgets ------------------------------------------------

/** Search field of the merged people, possible duplicates and merge pages. */
@Composable
internal fun MergeSearchField(query: String, onQueryChange: (String) -> Unit, placeholder: String) =
    MergeTextField(query, onQueryChange, placeholder) {
        Icon(
            Icons.Outlined.Search,
            contentDescription = null,
            tint = OmTheme.colors.textMuted,
            modifier = Modifier.size(18.dp),
        )
    }

@Composable
internal fun MergeTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    leading: (@Composable () -> Unit)? = null,
) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.bgTertiary)
            .border(1.dp, c.border, RoundedCornerShape(OmRadius.medium))
            .heightIn(min = 48.dp)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        leading?.invoke()
        Box(Modifier.weight(1f)) {
            if (value.isEmpty()) {
                Text(placeholder, fontSize = 14.sp, color = c.textMuted)
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                textStyle = TextStyle(color = c.textPrimary, fontSize = 14.sp),
                cursorBrush = SolidColor(c.accent),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** Segmented control matching the iOS native picker look (active segment = bgPrimary). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun MergeSegmented(options: List<String>, selectedIndex: Int, onSelect: (Int) -> Unit) {
    val c = OmTheme.colors
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        options.forEachIndexed { i, label ->
            SegmentedButton(
                selected = i == selectedIndex,
                onClick = { onSelect(i) },
                shape = SegmentedButtonDefaults.itemShape(i, options.size),
                icon = {},
                colors = SegmentedButtonDefaults.colors(
                    activeContainerColor = c.bgPrimary,
                    activeContentColor = c.textPrimary,
                    activeBorderColor = c.border,
                    inactiveContainerColor = Color.Transparent,
                    inactiveContentColor = c.textSecondary,
                    inactiveBorderColor = c.border,
                ),
            ) {
                Text(label, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }
        }
    }
}

// --- Previews --------------------------------------------------------------

private val previewIconFor: (String) -> SourceIconModel = { id -> SourceIconModel(fallbackInitial = id.take(1).uppercase()) }

private fun sampleRules(): List<MergeRule> = listOf(
    MergeRule(
        id = "r-user",
        kind = "user",
        sideA = MergeRuleSide("email", "maya.reeves@example.com"),
        sideB = MergeRuleSide("phone", "+1 (555) 010-0042"),
        winnerSide = "a",
        reason = "same person, work + mobile",
        resolvedSideA = listOf(
            MergeRulePerson("p-maya", "Maya Reeves", aliases = listOf(MergeRuleSide("email", "maya.reeves@example.com")), sourceIds = listOf("gmail:a", "notes:c")),
        ),
        resolvedSideB = listOf(
            MergeRulePerson("p-maya-ph", "Maya (mobile)", sourceIds = listOf("messages:e"), mergedIntoCanonicalName = "Maya Reeves"),
        ),
    ),
    MergeRule(
        id = "r-system",
        kind = "system",
        sideA = MergeRuleSide("name", "Jamie Lopez"),
        sideB = MergeRuleSide("email", "jamie.lopez@example.org"),
        winnerSide = "b",
        reason = "exact-name auto-detect",
        resolvedSideA = listOf(
            MergeRulePerson("p-jamie-n", "Jamie Lopez", sourceIds = listOf("files:b"), mergedIntoCanonicalName = "jamie.lopez@example.org"),
        ),
        resolvedSideB = listOf(
            MergeRulePerson("p-jamie", "Jamie Lopez", aliases = listOf(MergeRuleSide("email", "jamie.lopez@example.org")), sourceIds = listOf("gmail:a")),
        ),
    ),
    MergeRule(
        id = "c-a", kind = "user", groupId = "grp",
        sideA = MergeRuleSide("email", "david.lin@example.com"),
        sideB = MergeRuleSide("name", "David Lin"),
        winnerSide = "a",
        resolvedSideA = listOf(MergeRulePerson("p-david", "David Lin", aliases = listOf(MergeRuleSide("email", "david.lin@example.com")), sourceIds = listOf("gmail:a"))),
        resolvedSideB = listOf(MergeRulePerson("p-david-n", "d.lin", sourceIds = listOf("messages:e"), mergedIntoCanonicalName = "David Lin")),
    ),
    MergeRule(
        id = "c-b", kind = "user", groupId = "grp",
        sideA = MergeRuleSide("email", "david.lin@example.com"),
        sideB = MergeRuleSide("email", "d.lin@stellarsound.example.com"),
        winnerSide = "a",
        resolvedSideA = listOf(MergeRulePerson("p-david", "David Lin", aliases = listOf(MergeRuleSide("email", "david.lin@example.com")), sourceIds = listOf("gmail:a"))),
        resolvedSideB = listOf(MergeRulePerson("p-david-alt", "d.lin (work)", sourceIds = listOf("imap:w"), mergedIntoCanonicalName = "David Lin")),
    ),
)

@Preview(name = "Merged people · content · dark")
@Composable
private fun MergeRulesPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        MergeRulesContent(
            state = Loadable.Content(MergeIdentity.build(sampleRules(), MergeTriggerFilter.ALL, "")),
            onBack = {}, onRetry = {}, iconFor = previewIconFor,
        )
    }
}

@Preview(name = "Merged people · content · light")
@Composable
private fun MergeRulesPreviewLight() {
    OmnesisTheme(darkTheme = false) {
        MergeRulesContent(
            state = Loadable.Content(MergeIdentity.build(sampleRules(), MergeTriggerFilter.ALL, "")),
            onBack = {}, onRetry = {}, iconFor = previewIconFor,
        )
    }
}

@Preview(name = "Merged people · empty · dark")
@Composable
private fun MergeRulesEmptyPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        MergeRulesContent(
            state = Loadable.Content(emptyList()),
            onBack = {}, onRetry = {}, iconFor = previewIconFor,
        )
    }
}
