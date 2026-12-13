// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.transport.dto.*
import kotlinx.coroutines.CancellationException

internal enum class SourceFilterBoundary { ALL, ONLY, EXCEPT }

private enum class SourceFilterStage { MODE, MATCHES, REVIEW }

/** Carries the filter being edited across a configuration change. */
private val SourceFilterSaver = Saver<SourceFilter, String>(
    save = { OmnesisJson.encodeToString(SourceFilter.serializer(), it) },
    restore = { OmnesisJson.decodeFromString(SourceFilter.serializer(), it) },
)

/**
 * The filter [draft] holds for one account under [capability], opened in the editor below. Every screen that edits a
 * level's filters opens them here; [changed] receives the edited filter, or null for no filter.
 */
@Composable
internal fun AccessLevelFilterEditor(
    draft: AccessLevelDraft, overview: AccessOverview, sourceId: String, capability: AccessCapability, session: FilterEditorSession,
    navigation: SourceFilterNavigation, iconFor: (String) -> SourceIconModel, nameFor: (String) -> String?, onClose: () -> Unit, changed: (SourceFilter?) -> Unit,
) {
    val source = overview.sources.firstOrNull { it.id == sourceId } ?: disconnectedAccount(sourceId, nameFor)
    SourceFilterEditor(source, draft.id, capability.wire, draft.rule(capability)?.scopePolicies?.firstOrNull { it.sourceId == source.id },
        overview.sourceFilters?.enabled == true, session, onClose = onClose, navigation = navigation.of(source, capability),
        icon = accessSourceIcon(source, iconFor), nameFor = nameFor, changed = changed)
}

/**
 * One account’s filter for one capability, in three steps: what to share, which content matches, and a
 * review of the result. A filter whose account is no longer connected, or no longer offers a field the filter
 * matches on, opens on its review, where saved items can be removed but none added. A filter this editor
 * cannot author, or any filter while editing is switched off, is shown as saved and only closed. Counts never
 * hold up applying a filter: they arrive by themselves.
 */
@Composable
internal fun SourceFilterEditor(
    source: AccessSourceInstance, levelId: String, capability: String, initialPolicy: SourceFilter?,
    authoringEnabled: Boolean, gateway: FilterEditorGateway, onClose: () -> Unit,
    navigation: SourceFilterPickerState? = null, icon: SourceIconModel = SourceIconModel(),
    nameFor: (String) -> String? = { null }, changed: (SourceFilter?) -> Unit,
) {
    val colors = AccessUi.colors
    val session = remember(gateway) { gateway.editorSession() }
    // Names arrive with the previews and choices this session reads; a row shows its name as soon as one does.
    val hints by session.hints.collectAsState()
    var policy by rememberSaveable(source.id, levelId, capability, stateSaver = SourceFilterSaver) { mutableStateOf((initialPolicy ?: SourceFilter.empty(source.id, levelId, capability)).copy(audience = FilterAudience(levelId, capability))) }
    // Read for a disconnected account too: the gateway still names and captions its saved entries, and says it is gone.
    val loaded = rememberFilterEditor(session, source.id, requireFresh = true)
    val editor = loaded.editor
    val ready = editor?.matchesReady == true
    val connected = source.available && source.filterable && editor?.connected != false
    val savedRefs = remember(initialPolicy) { initialPolicy?.rules?.firstOrNull()?.match.orEmpty() }
    // The owner can always keep or trim a filter this editor can express. Items can be added only while the account
    // is connected and still offers every field the saved filter matches on.
    val writable = authoringEnabled && policy.editable
    val offered = editor == null || (initialPolicy == null || (initialPolicy.sourceId == source.id && savedRefs.all { editor.field(it.fieldPath) != null }))
    val pickable = writable && connected && offered
    val removeOnly = writable && !pickable
    val savedBoundary = when {
        initialPolicy == null || (initialPolicy.editable && initialPolicy.rules.single().match.isEmpty() && initialPolicy.otherwise == "share") -> SourceFilterBoundary.ALL
        initialPolicy.rules.firstOrNull()?.action == "share" -> SourceFilterBoundary.ONLY
        else -> SourceFilterBoundary.EXCEPT
    }
    var boundary by rememberSaveable(source.id, levelId, capability) { mutableStateOf(savedBoundary) }
    var chosenStage by rememberSaveable(source.id, levelId, capability) { mutableStateOf(if (pickable) SourceFilterStage.MODE else SourceFilterStage.REVIEW) }
    val stage = when {
        !pickable -> SourceFilterStage.REVIEW
        !ready -> SourceFilterStage.MODE
        else -> chosenStage
    }
    LaunchedEffect(ready) { if (!ready && editor != null) chosenStage = SourceFilterStage.MODE }
    val picker = remember(session, source.id, capability) { navigation ?: SourceFilterPickerState() }
    val refs = policy.rules.firstOrNull()?.match.orEmpty()
    fun setRefs(value: List<FilterRef>) { if (writable) policy = policy.copy(rules = listOf(policy.rules.single().copy(match = value))) }
    fun choose(value: SourceFilterBoundary) {
        if (!pickable || (!ready && value != SourceFilterBoundary.ALL)) return
        boundary = value
        if (value != SourceFilterBoundary.ALL) policy = policy.copy(rules = listOf(FilterRule(refs, if (value == SourceFilterBoundary.ONLY) "share" else "hide")), otherwise = if (value == SourceFilterBoundary.ONLY) "hide" else "share")
    }
    fun back() {
        if (!pickable) return onClose()
        chosenStage = when (stage) {
            SourceFilterStage.REVIEW -> SourceFilterStage.MATCHES
            SourceFilterStage.MATCHES -> SourceFilterStage.MODE
            SourceFilterStage.MODE -> { onClose(); SourceFilterStage.MODE }
        }
    }
    // Resolve saved names before the choices open, including fields not shown yet.
    // This warms names only; the review below still asks for the exact current filter.
    LaunchedEffect(session, initialPolicy, writable) {
        if (!writable || initialPolicy == null || initialPolicy.sourceId != source.id ||
            initialPolicy.rules.flatMap { it.match }.none { session.label(source.id, it) == null }) return@LaunchedEffect
        try { session.preview(initialPolicy.copy(audience = FilterAudience(levelId, capability))) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { /* A failed name read cannot change the saved filter. The review asks again. */ }
    }
    // The gateway previews only the shapes this editor can author, and a filter that can only be trimmed is saved without counts.
    val previewing = stage == SourceFilterStage.REVIEW && refs.isNotEmpty() && !removeOnly
    val result = rememberPolicyPreview(session, policy, active = previewing)
    if (stage == SourceFilterStage.MATCHES) {
        SourceFilterPicker(source, session, onClose, capability, refs, picker, icon = icon, nameFor = nameFor, onBack = { chosenStage = SourceFilterStage.MODE },
            onSelectionChange = ::setRefs) { selection -> setRefs(selection); chosenStage = SourceFilterStage.REVIEW }
        return
    }
    val allContent = stage == SourceFilterStage.MODE && boundary == SourceFilterBoundary.ALL
    val title = capabilityTitle(capability)
    AccessFullscreenDialog(onDismissRequest = ::back) {
        Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), color = colors.background) {
            AccessTaskScaffold(
                title = stringResource(R.string.access_filter_title, title),
                question = stringResource(if (stage == SourceFilterStage.MODE) R.string.access_filter_question_mode else R.string.access_filter_question_review),
                primary = stringResource(when {
                    !writable || allContent || (stage == SourceFilterStage.MODE && !ready) -> R.string.access_action_done
                    stage == SourceFilterStage.MODE -> R.string.access_action_continue
                    else -> R.string.access_filter_apply
                }),
                enabled = when {
                    !writable || stage == SourceFilterStage.MODE -> true
                    removeOnly -> refs.map(::filterRefKey) != savedRefs.map(::filterRefKey)
                    else -> policy.withinLimits && refs.isNotEmpty()
                },
                onPrimary = {
                    when {
                        !writable -> onClose()
                        allContent -> changed(null)
                        stage == SourceFilterStage.MODE && !ready -> onClose()
                        stage == SourceFilterStage.MODE -> chosenStage = SourceFilterStage.MATCHES
                        removeOnly -> changed(policy.takeIf { refs.isNotEmpty() })
                        policy.withinLimits && refs.isNotEmpty() -> changed(policy)
                    }
                },
                // The first screen only cancels; a later step goes back, with Cancel beside it to leave the editor.
                leading = stringResource(if (!writable) R.string.access_action_close else if (stage == SourceFilterStage.MODE || removeOnly) R.string.access_action_cancel else R.string.access_action_back),
                onLeading = ::back, onCancel = if (pickable && stage != SourceFilterStage.MODE) onClose else null,
                focusKey = result.failure, account = { AccessAccountLine(source.accountName(nameFor), icon) },
            ) {
                if (stage == SourceFilterStage.MODE) {
                    AccessOptions {
                        AccessChoice(ALL_CONTENT, stringResource(R.string.access_filter_mode_all_detail), boundary == SourceFilterBoundary.ALL) { choose(SourceFilterBoundary.ALL) }
                        if (ready) AccessChoice(stringResource(R.string.access_filter_mode_only), stringResource(R.string.access_filter_mode_only_detail), boundary == SourceFilterBoundary.ONLY) { choose(SourceFilterBoundary.ONLY) }
                        if (ready) AccessChoice(stringResource(R.string.access_filter_mode_except), stringResource(R.string.access_filter_mode_except_detail), boundary == SourceFilterBoundary.EXCEPT) { choose(SourceFilterBoundary.EXCEPT) }
                    }
                    if (initialPolicy != null && (allContent || !ready)) {
                        AccessGap(12.dp)
                        AccessNotice(stringResource(if (allContent) R.string.access_filter_remove_warning else R.string.access_filter_saved_kept))
                    }
                    if (!ready) {
                        AccessGap(AccessUi.SectionGap)
                        FilterPreparation(loaded, session, source.id, source.accountName(nameFor).source)
                    }
                } else {
                    val notice = when {
                        !policy.editable -> stringResource(R.string.access_filter_uneditable)
                        !writable -> stringResource(R.string.access_filter_editing_off)
                        // A gone account, or one with nothing to filter on, is explained in the gateway's words.
                        removeOnly -> editor?.profileText
                        else -> null
                    }
                    notice?.let { AccessNotice(it); AccessGap(20.dp) }
                    AccessPill(scopePolicyActionLabel(policy), scopePolicyTone(policy))
                    AccessGap(AccessUi.ContentGap)
                    if (policy.editable) {
                        AccessSectionHeading(stringResource(R.string.access_filter_selected_title))
                        AccessGap(4.dp)
                        if (refs.isEmpty()) Text(stringResource(R.string.access_filter_none_left), style = AccessType.RowSecondary, color = colors.secondary, modifier = Modifier.padding(vertical = 8.dp))
                        // An item saved by its id alone has no name until a preview or the choices supply one.
                        refs.forEachIndexed { index, ref ->
                            AccessSelectedFilterRow(ref, source.id, editor.fieldOf(ref), hints, last = index == refs.lastIndex, preview = result.preview,
                                count = result.count(ref), counting = previewing && result.counting,
                                remove = if (removeOnly) { { setRefs(refs.filterNot { filterRefKey(it) == filterRefKey(ref) }) } } else null)
                        }
                        if (pickable && !policy.withinLimits) { AccessGap(12.dp); AccessNotice(filterLimitMessage(), error = true) }
                    } else SavedRules(policy, source, editor, hints)
                    if (policy.editable && previewing) {
                        AccessGap(AccessUi.SectionGap)
                        AccessSectionHeading(stringResource(R.string.access_filter_result))
                        AccessGap(AccessUi.HeadingGap)
                        val failure = result.failure
                        val preview = result.preview
                        when {
                            failure != null -> { AccessNotice(stringResource(R.string.access_filter_counts_unavailable), error = true); AccessTextAction(stringResource(R.string.access_action_try_again), onClick = result.retry) }
                            preview == null || !result.settled -> AccessProgressLine(stringResource(R.string.access_filter_counting))
                            !preview.connected -> Unit
                            else -> FilterResult(preview, session, policy)
                        }
                    }
                }
            }
        }
    }
}

/**
 * The result of a filter: how many records it shares and hides, then, only when there are any, the gateway's
 * sentences for records too old for the filter and records it cannot match.
 */
@Composable
private fun FilterResult(result: FilterPreview, session: FilterEditorSession, policy: SourceFilter) {
    AccessStatPair(result.visible, result.hidden)
    HiddenRecordLines(result, session, policy)
}

/** A saved filter this editor cannot author, stated rule by rule as it is stored. */
@Composable
private fun SavedRules(policy: SourceFilter, source: AccessSourceInstance, editor: FilterEditor?, hints: Map<Pair<String, String>, FilterEntryHint>) {
    val colors = AccessUi.colors
    AccessSectionHeading(stringResource(R.string.access_filter_saved_rules))
    AccessGap(AccessUi.HeadingGap)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        policy.rules.forEach { rule ->
            val action = when (rule.action) {
                "share" -> stringResource(R.string.access_filter_saved_rule_share)
                "hide" -> stringResource(R.string.access_filter_saved_rule_hide)
                else -> stringResource(R.string.access_filter_saved_rule_other, rule.action.replaceFirstChar { it.uppercase() })
            }
            Text(action, style = AccessType.RowTitle, color = colors.primary)
            rule.match.forEach { ref -> AccessDetailText(filterItemLabel(ref, source.id, hints) ?: savedSelectionName(editor.fieldOf(ref))) }
        }
        Text(stringResource(R.string.access_filter_saved_rule_otherwise, policy.otherwise), style = AccessType.RowSecondary, color = colors.secondary)
    }
}
