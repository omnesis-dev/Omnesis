// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.MergeRule
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.displayName
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RowGroup

/** What the person page's merge controls can do; the defaults do nothing, for previews. */
data class PersonMergeActions(
    val onOpenPicker: () -> Unit = {},
    val onDeleteRule: (String) -> Unit = {},
    val onDismissNotice: () -> Unit = {},
)

// MARK: - On the person page

/** A merge or an unmerge in progress, or how the last one ended. */
@Composable
internal fun PersonMergeStatus(state: PersonMergeState, onDismissNotice: () -> Unit) {
    val c = OmTheme.colors
    val progress = state.progress
    val notice = state.notice
    if (progress != null) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            OmSpinner(color = c.accent, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
            Text(
                stringResource(
                    when (progress) {
                        PersonMergeState.Progress.APPLYING -> R.string.person_merge_applying
                        PersonMergeState.Progress.UPDATING -> R.string.person_merge_updating
                    },
                ),
                fontSize = 13.sp,
                color = c.textSecondary,
            )
        }
    } else if (notice != null) {
        OmnesisCard(Modifier.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
                    val failed = notice as? PersonMergeState.Notice.DeleteFailed
                    Text(
                        stringResource(
                            if (failed != null) R.string.person_rule_delete_failed else R.string.person_merge_pending_title,
                        ),
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = if (failed != null) c.danger else c.textPrimary,
                    )
                    Text(
                        failed?.let { peopleActionError(it.error) } ?: stringResource(R.string.person_merge_pending_body),
                        fontSize = 12.sp,
                        color = c.textSecondary,
                    )
                }
                IconButton(onClick = onDismissNotice) {
                    Icon(
                        Icons.Outlined.Close,
                        contentDescription = stringResource(R.string.people_self_dismiss),
                        tint = c.textMuted,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }
        }
    }
}

/**
 * Why a person was merged into somebody else, or, for a person merged with nobody, the merges that name them and are
 * waiting for the other side to turn up.
 */
@Composable
internal fun PersonMergeRules(rules: List<MergeRule>, dormant: Boolean, enabled: Boolean, onDelete: (MergeRule) -> Unit) {
    val title = stringResource(if (dormant) R.string.person_rules_dormant_title else R.string.person_rules_why)
    val body = stringResource(R.string.person_rules_dormant_body)
    RowGroup(header = title, footer = body.takeIf { dormant }) {
        rules.forEach { rule -> row { PersonRuleRow(rule, enabled) { onDelete(rule) } } }
    }
}

@Composable
private fun PersonRuleRow(rule: MergeRule, enabled: Boolean, onDelete: () -> Unit) {
    val c = OmTheme.colors
    val winnerIsA = rule.winnerSide != "b"
    val loser = if (winnerIsA) rule.sideB else rule.sideA
    val winner = if (winnerIsA) rule.sideA else rule.sideB
    Column(Modifier.fillMaxWidth().padding(start = OmSpacing.lg, end = OmSpacing.lg, top = OmSpacing.md)) {
        Text(
            stringResource(R.string.person_rule_same, loser.alias, winner.alias),
            style = MaterialTheme.typography.bodyMedium,
            color = c.textPrimary,
        )
        rule.reason?.takeIf { it.isNotBlank() }?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        }
        TextButton(onClick = onDelete, enabled = enabled, contentPadding = PaddingValues(0.dp)) {
            Text(
                // Omnesis found this one by itself, so taking it back also stops it being found again.
                stringResource(if (rule.kind == "system") R.string.person_rule_veto else R.string.merge_undo_this),
                color = if (enabled) c.danger else c.textMuted,
            )
        }
    }
}

@Composable
internal fun DeleteMergeRuleDialog(onDismiss: () -> Unit, onConfirm: () -> Unit) {
    MergeConfirmDialog(
        title = stringResource(R.string.merge_undo_title),
        body = stringResource(R.string.merge_undo_one_body),
        confirm = stringResource(R.string.merge_undo),
        onDismiss = onDismiss,
        onConfirm = onConfirm,
    )
}

@Composable
internal fun MergeConfirmDialog(
    title: String,
    body: String,
    confirm: String,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(body) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(confirm, color = c.danger) } },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.settings_cancel), color = c.accent) }
        },
        containerColor = c.bgSecondary,
        titleContentColor = c.textPrimary,
        textContentColor = c.textSecondary,
    )
}

// MARK: - Choosing the other person

/** Body of the "Merge with…" bottom sheet: find the other person, then say which name stays. */
@Composable
internal fun PersonMergePickerBody(
    person: PersonDetail,
    state: MergePickerState,
    iconFor: (String) -> SourceIconModel,
    onQueryChange: (String) -> Unit,
    onSelect: (PersonSummary) -> Unit,
    onClearSelection: () -> Unit,
    onKeepTarget: (Boolean) -> Unit,
    onReasonChange: (String) -> Unit,
    onCreate: () -> Unit,
    onOpenPerson: (id: String, name: String?) -> Unit = { _, _ -> },
) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(OmTheme.colors.bgPrimary)
            .verticalScroll(rememberScrollState())
            .padding(start = OmSpacing.lg, end = OmSpacing.lg, bottom = OmSpacing.xl),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.lg),
    ) {
        val selected = state.selected
        if (selected == null) {
            PickerSearch(person, state, iconFor, onQueryChange, onSelect)
        } else {
            PageHeader(
                stringResource(R.string.person_merge_choose),
                detail = stringResource(R.string.person_merge_become_one, person.displayName, selected.displayName),
            )
            state.target?.let { PickerChoices(person, it, state, onKeepTarget, onReasonChange, onCreate) }
                ?: PickerBusy(stringResource(R.string.access_state_loading))
            val view = stringResource(R.string.merge_view_person, selected.displayName)
            val other = stringResource(R.string.person_merge_other)
            RowGroup {
                link(view, icon = Icons.Outlined.Person) { onOpenPerson(selected.id, selected.displayName) }
                action(
                    other,
                    icon = Icons.AutoMirrored.Outlined.Undo,
                    enabled = !state.creating,
                    modifier = Modifier.testTag("person-merge-clear"),
                    onClick = onClearSelection,
                )
            }
        }
    }
}

@Composable
private fun PickerSearch(
    person: PersonDetail,
    state: MergePickerState,
    iconFor: (String) -> SourceIconModel,
    onQueryChange: (String) -> Unit,
    onSelect: (PersonSummary) -> Unit,
) {
    PageHeader(stringResource(R.string.person_merge_create), detail = stringResource(R.string.person_merge_who, person.displayName))
    MergeSearchField(state.query, onQueryChange, stringResource(R.string.merge_search_people))
    val error = state.error
    when {
        error != null -> GroupedOutcome(peopleActionError(error), failed = true)
        state.searching && state.results.isEmpty() -> PickerBusy(stringResource(R.string.person_merge_searching))
        state.results.isNotEmpty() -> RowGroup {
            state.results.forEach { found -> row(leading = PersonRowAvatar) { PickerPerson(found, iconFor) { onSelect(found) } } }
        }
        state.query.isNotBlank() && !state.searching -> Text(
            stringResource(R.string.merge_nobody_matches),
            style = MaterialTheme.typography.bodyMedium,
            color = OmTheme.colors.textSecondary,
        )
    }
}

@Composable
private fun PickerPerson(person: PersonSummary, iconFor: (String) -> SourceIconModel, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 56.dp)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        PeopleAvatar(name = person.displayName, isSelf = person.isSelf, size = PersonRowAvatar)
        Text(person.displayName, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary)
        PersonSourceStrip(sourceIds = person.sourceIds.orEmpty(), iconFor = iconFor, max = 4)
    }
}

@Composable
private fun PickerChoices(
    person: PersonDetail,
    target: PersonDetail,
    state: MergePickerState,
    onKeepTarget: (Boolean) -> Unit,
    onReasonChange: (String) -> Unit,
    onCreate: () -> Unit,
) {
    val c = OmTheme.colors
    val side = bestMergeAlias(person)
    val targetSide = bestMergeAlias(target)
    if (side == null || targetSide == null) {
        GroupedOutcome(stringResource(R.string.person_merge_impossible), failed = true)
        return
    }
    val names = stringResource(R.string.person_merge_keep)
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        RowGroup(header = names) {
            row { KeepOption(person, side, selected = !state.keepTarget, enabled = !state.creating) { onKeepTarget(false) } }
            row { KeepOption(target, targetSide, selected = state.keepTarget, enabled = !state.creating) { onKeepTarget(true) } }
        }
        nameOnlyWarning(person, target, side, targetSide)?.let {
            Text(it, Modifier.padding(horizontal = OmSpacing.xs), style = MaterialTheme.typography.bodySmall, color = c.warning)
        }
    }
    MergeTextField(value = state.reason, onValueChange = onReasonChange, placeholder = stringResource(R.string.person_merge_reason))
    state.error?.let { GroupedOutcome(peopleActionError(it), failed = true) }
    Button(
        onClick = onCreate,
        enabled = !state.creating,
        colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("person-merge-create"),
    ) {
        Text(stringResource(if (state.creating) R.string.person_merge_applying else R.string.person_merge_create))
    }
}

/** A merge matched by name also catches anybody else of that name, so the owner is asked to look twice. */
@Composable
private fun nameOnlyWarning(person: PersonDetail, target: PersonDetail, side: MergeRuleSide, targetSide: MergeRuleSide): String? = when {
    side.aliasType == "name" && targetSide.aliasType == "name" -> stringResource(R.string.person_merge_warn_names)
    isFallbackAlias(person, side) -> stringResource(R.string.person_merge_warn_fallback, person.displayName)
    isFallbackAlias(target, targetSide) -> stringResource(R.string.person_merge_warn_fallback, target.displayName)
    else -> null
}

@Composable
private fun KeepOption(person: PersonDetail, side: MergeRuleSide, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    GroupedRow(
        person.displayName,
        caption = side.alias.takeIf { it != person.displayName && side.aliasType != "lid" },
        modifier = Modifier.selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick),
        trailing = if (selected) {
            { Icon(Icons.Outlined.Check, contentDescription = null, tint = OmTheme.colors.accent, modifier = Modifier.size(22.dp)) }
        } else {
            null
        },
    )
}

@Composable
private fun PickerBusy(label: String) {
    val c = OmTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        OmSpinner(color = c.accent, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
        Text(label, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
    }
}
