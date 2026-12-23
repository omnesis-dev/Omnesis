// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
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
                IconButton(onClick = onDismissNotice, modifier = Modifier.size(28.dp)) {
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
 * The rules behind a merged-away person, or, on a person nothing is merged with, the rules
 * that name one of their aliases and match nobody else at the moment.
 */
@Composable
internal fun PersonMergeRules(
    rules: List<MergeRule>,
    dormant: Boolean,
    enabled: Boolean,
    onDelete: (MergeRule) -> Unit,
) {
    val c = OmTheme.colors
    OmnesisCard(Modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Text(
                if (dormant) stringResource(R.string.person_rules_dormant_title)
                else pluralStringResource(R.plurals.person_rules_caused_by, rules.size, rules.size),
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
            )
            if (dormant) {
                Text(stringResource(R.string.person_rules_dormant_body), fontSize = 11.sp, color = c.textSecondary)
            }
            rules.forEach { rule ->
                HorizontalDivider(color = c.borderLight)
                PersonRuleRow(rule, enabled = enabled, onDelete = { onDelete(rule) })
            }
        }
    }
}

@Composable
private fun PersonRuleRow(rule: MergeRule, enabled: Boolean, onDelete: () -> Unit) {
    val c = OmTheme.colors
    val winnerIsA = rule.winnerSide != "b"
    val loser = if (winnerIsA) rule.sideB else rule.sideA
    val winner = if (winnerIsA) rule.sideA else rule.sideB
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            MergeRuleSides(loser, winner)
            rule.reason?.takeIf { it.isNotBlank() }?.let {
                Text(
                    it,
                    fontSize = 11.sp,
                    fontStyle = FontStyle.Italic,
                    color = c.textMuted,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        TextButton(onClick = onDelete, enabled = enabled) {
            Text(
                // A rule the gateway detected by itself is vetoed, so it is not detected again.
                stringResource(if (rule.kind == "system") R.string.person_rule_veto else R.string.person_rule_remove),
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (enabled) c.danger else c.textMuted,
            )
        }
    }
}

/** `loser → winner`, one alias per line so long addresses stay readable. */
@Composable
private fun MergeRuleSides(loser: MergeRuleSide, winner: MergeRuleSide) {
    val c = OmTheme.colors
    Text(loser.alias, fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = c.textSecondary)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        Icon(
            Icons.AutoMirrored.Outlined.ArrowForward,
            contentDescription = null,
            tint = c.textMuted,
            modifier = Modifier.size(14.dp),
        )
        Text(winner.alias, fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = c.textPrimary)
    }
}

@Composable
internal fun DeleteMergeRuleDialog(onDismiss: () -> Unit, onConfirm: () -> Unit) {
    MergeConfirmDialog(
        title = stringResource(R.string.person_rule_delete_title),
        body = stringResource(R.string.person_rule_delete_body),
        confirm = stringResource(R.string.person_rule_remove),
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

/** Body of the "Merge with…" bottom sheet: find a person, then say which identity survives. */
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
) {
    val c = OmTheme.colors
    Column(
        Modifier
            .fillMaxWidth()
            .background(c.bgPrimary)
            .verticalScroll(rememberScrollState())
            .padding(start = OmSpacing.lg, end = OmSpacing.lg, bottom = OmSpacing.xl),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(
            stringResource(R.string.person_merge_title, person.displayName),
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
        )
        if (state.selected == null) {
            MergeSearchField(state.query, onQueryChange, stringResource(R.string.person_merge_search))
            state.error?.let { PickerError(it) }
            when {
                state.searching && state.results.isEmpty() -> PickerBusy(stringResource(R.string.person_merge_searching))
                state.query.isNotBlank() && !state.searching && state.results.isEmpty() && state.error == null ->
                    Text(stringResource(R.string.person_merge_no_people), fontSize = 13.sp, color = c.textMuted)
                else -> Column {
                    state.results.forEachIndexed { index, found ->
                        if (index > 0) HorizontalDivider(color = c.borderLight)
                        PickerRow(found, iconFor, onClick = { onSelect(found) })
                    }
                }
            }
        } else {
            PickerSelection(state.selected, iconFor, enabled = !state.creating, onClear = onClearSelection)
            val target = state.target
            if (target == null) {
                PickerBusy(stringResource(R.string.person_merge_resolving))
            } else {
                PickerRule(person, target, state, onKeepTarget, onReasonChange, onCreate)
            }
            state.error?.let { PickerError(it) }
        }
    }
}

@Composable
private fun PickerRow(person: PersonSummary, iconFor: (String) -> SourceIconModel, onClick: () -> Unit) {
    PickerPerson(person, iconFor, Modifier.clickable(onClick = onClick)) {}
}

@Composable
private fun PickerSelection(
    person: PersonSummary,
    iconFor: (String) -> SourceIconModel,
    enabled: Boolean,
    onClear: () -> Unit,
) {
    val c = OmTheme.colors
    OmnesisCard(Modifier.fillMaxWidth(), padding = 0.dp) {
        PickerPerson(person, iconFor, Modifier.padding(start = OmSpacing.md)) {
            IconButton(onClick = onClear, enabled = enabled) {
                Icon(
                    Icons.Outlined.Close,
                    contentDescription = stringResource(R.string.merge_clear),
                    tint = c.textMuted,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }
}

@Composable
private fun PickerPerson(
    person: PersonSummary,
    iconFor: (String) -> SourceIconModel,
    modifier: Modifier,
    trailing: @Composable () -> Unit,
) {
    val c = OmTheme.colors
    Row(
        modifier.fillMaxWidth().heightIn(min = 52.dp).padding(vertical = OmSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        PeopleAvatar(name = person.displayName, isSelf = person.isSelf, size = 32.dp)
        Text(
            person.displayName,
            fontSize = 14.sp,
            fontWeight = FontWeight.Medium,
            color = c.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        PersonSourceStrip(sourceIds = person.sourceIds.orEmpty(), iconFor = iconFor, max = 4)
        trailing()
    }
}

@Composable
private fun PickerRule(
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
        Text(
            stringResource(
                if (side == null) R.string.person_merge_no_alias_this else R.string.person_merge_no_alias_target,
            ),
            fontSize = 13.sp,
            color = c.danger,
        )
        return
    }
    Column {
        KeepOption(person.displayName, selected = !state.keepTarget, enabled = !state.creating) { onKeepTarget(false) }
        KeepOption(target.displayName, selected = state.keepTarget, enabled = !state.creating) { onKeepTarget(true) }
    }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(stringResource(R.string.person_merge_will_create), fontSize = 12.sp, color = c.textSecondary)
        if (state.keepTarget) MergeRuleSides(side, targetSide) else MergeRuleSides(targetSide, side)
    }
    if (isFallbackAlias(person, side) || isFallbackAlias(target, targetSide)) {
        Text(stringResource(R.string.person_merge_warn_fallback), fontSize = 12.sp, color = c.warning)
    }
    if (side.aliasType == "name" && targetSide.aliasType == "name") {
        Text(stringResource(R.string.person_merge_warn_names), fontSize = 12.sp, color = c.warning)
    }
    MergeTextField(
        value = state.reason,
        onValueChange = onReasonChange,
        placeholder = stringResource(R.string.person_merge_reason),
    )
    Button(
        onClick = onCreate,
        enabled = !state.creating,
        colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            stringResource(if (state.creating) R.string.person_merge_creating else R.string.person_merge_create),
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun KeepOption(name: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        RadioButton(
            selected = selected,
            onClick = null,
            enabled = enabled,
            colors = RadioButtonDefaults.colors(selectedColor = c.accent, unselectedColor = c.textMuted),
        )
        Text(stringResource(R.string.person_merge_keep, name), fontSize = 14.sp, color = c.textPrimary)
    }
}

@Composable
private fun PickerBusy(label: String) {
    val c = OmTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        OmSpinner(color = c.accent, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
        Text(label, fontSize = 13.sp, color = c.textMuted)
    }
}

@Composable
private fun PickerError(error: Throwable) {
    Text(peopleActionError(error), fontSize = 13.sp, color = OmTheme.colors.danger)
}
