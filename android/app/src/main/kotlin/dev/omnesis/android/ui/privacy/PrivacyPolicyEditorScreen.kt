// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import android.icu.text.ListFormatter
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow
import java.text.NumberFormat

/**
 * Edits one policy, a section at a time or as one text. Going back keeps the draft; only discarding it or saving it
 * ends it.
 */
@Composable
internal fun PrivacyPolicyEditor(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions, startAsText: Boolean = false) {
    val policy = remember(state.editedText) { PrivacyPolicySections(state.editedText) }
    var asText by rememberSaveable { mutableStateOf(startAsText) }
    var rule by rememberSaveable { mutableStateOf<String?>(null) }
    var section by rememberSaveable(stateSaver = PolicySectionSaver) { mutableStateOf<PrivacyPolicySections.Section?>(null) }
    var discarding by rememberSaveable { mutableStateOf(false) }
    val openRule = rule
    val openSection = section
    when {
        openRule != null -> PolicyRulePage(state.editedText, openRule, actions.write) { rule = null }
        openSection != null -> PolicySectionPage(state.editedText, openSection, actions.write) { section = null }
        policy.rows == null || asText -> PolicyTextEditor(
            state, actions, readable = policy.rows != null,
            // Stays on the text being typed, even once it reads as sections.
            write = { asText = true; actions.write(it) }, bySection = { asText = false }, discard = { discarding = true },
        )
        else -> GatewaySettingsPage(
            stringResource(R.string.policy_edit), actions.back,
            actions = { PolicyBarAction(stringResource(R.string.policy_review), enabled = state.canReview, onClick = actions.review) },
        ) {
            PageHeader(state.displayName())
            if (state.draftIsStale) GroupedSection { NoteRow(stringResource(R.string.policy_draft_stale), Tone.WARNING) }
            PolicySectionGroups(policy, actions.write, openRule = { rule = it.label }, openSection = { section = it })
            GroupedSection {
                if (state.editedText.length > PrivacyPolicyLimits.TEXT) NoteRow(policyTooLong(), Tone.WARNING)
                ActionRow(stringResource(R.string.policy_edit_as_text)) { asText = true }
            }
            if (state.draft != null) GroupedSection {
                ActionRow(stringResource(R.string.policy_discard), danger = true) { discarding = true }
            }
        }
    }
    if (discarding) Confirm(
        stringResource(R.string.policy_discard_title), stringResource(R.string.policy_discard_body), stringResource(R.string.policy_discard),
        dismiss = stringResource(R.string.policy_keep_editing), onDismiss = { discarding = false }, onConfirm = actions.discard,
    )
}

/** The whole policy as one text: the owner's choice, and the only way when it cannot be read as sections. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PolicyTextEditor(
    state: PrivacyPolicyUiState,
    actions: PrivacyPolicyActions,
    readable: Boolean,
    write: (String) -> Unit,
    bySection: () -> Unit,
    discard: () -> Unit,
) {
    // The field owns what is typed and reports it, so the cursor never waits for the draft to come back.
    var text by remember { mutableStateOf(state.editedText) }
    GatewaySettingsScaffold(
        stringResource(R.string.policy_edit),
        actions.back,
        actions = { PolicyBarAction(stringResource(R.string.policy_review), enabled = state.canReview, onClick = actions.review) },
    ) { modifier ->
        Column(modifier.padding(OmSpacing.lg), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            PageHeader(state.displayName())
            if (state.draftIsStale) Note(stringResource(R.string.policy_draft_stale), Tone.WARNING)
            if (!readable) Note(stringResource(R.string.policy_only_as_text))
            PolicyTextField(
                text, { text = it; write(it) }, stringResource(R.string.policy_editor_label), "policy.editor", Modifier.weight(1f),
            )
            if (text.length > PrivacyPolicyLimits.TEXT) Note(policyTooLong(), Tone.WARNING)
            if (readable || state.draft != null) FlowRow(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
                if (readable) TextButton(bySection) { Text(stringResource(R.string.policy_edit_by_section), color = OmTheme.colors.accent) }
                if (state.draft != null) TextButton(discard) { Text(stringResource(R.string.policy_discard), color = OmTheme.colors.danger) }
            }
        }
    }
}

@Composable
private fun policyTooLong(): String =
    stringResource(R.string.policy_too_long, NumberFormat.getIntegerInstance().format(PrivacyPolicyLimits.TEXT))

/** The last step before a policy changes: what changes, the access it reaches, and every changed line one tap away. */
@Composable
internal fun PrivacyPolicyReview(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions) {
    val before = state.policy?.policy.orEmpty()
    var lines by rememberSaveable { mutableStateOf(false) }
    if (lines) {
        BackHandler { lines = false }
        PolicyLines(before, state.editedText) { lines = false }
        return
    }
    GatewaySettingsPage(
        stringResource(R.string.policy_review_changes),
        actions.back,
        actions = { PolicyBarAction(stringResource(R.string.policy_save), enabled = state.canSave, busy = state.busy, onClick = actions.save) },
    ) {
        PageHeader(state.displayName())
        if (state.draftIsStale) GroupedSection { NoteRow(stringResource(R.string.policy_draft_stale), Tone.WARNING) }
        state.notice?.takeIf { it.failed }?.let { PolicyNoticeGroup(it) }
        PolicyCredentialReview(before, state.editedText)
        PolicyChanges(before, state.editedText) { lines = true }
        AffectedAccess(state, actions.retryAccess)
    }
}

/** What two texts of a policy say differently, rule by rule, with every changed line one tap away. */
@Composable
private fun PolicyChanges(before: String, after: String, openLines: () -> Unit) {
    val changes = remember(before, after) { PrivacyPolicyChanges.between(before, after) }
    GroupedSection(stringResource(R.string.policy_changes)) {
        changes.rules.forEach { rule -> ChangedRule(rule) }
        changes.wording()?.let { GroupedRow(stringResource(R.string.policy_wording), it) }
        LinkRow(stringResource(R.string.policy_line_by_line), onClick = openLines)
    }
}

@Composable
private fun ChangedRule(rule: PrivacyPolicyChanges.Rule) {
    val c = OmTheme.colors
    val (icon, tint, spoken) = when (rule.kind) {
        PrivacyPolicyChanges.Kind.ADDED -> Triple(Icons.Outlined.Add, c.success, R.string.policy_diff_added)
        PrivacyPolicyChanges.Kind.REMOVED -> Triple(Icons.Outlined.Remove, c.danger, R.string.policy_diff_removed)
        PrivacyPolicyChanges.Kind.CHANGED -> Triple(Icons.AutoMirrored.Outlined.ArrowForward, c.accent, R.string.policy_changed)
    }
    GroupedRow(
        rule.name, rule.detail, modifier = Modifier.semantics(mergeDescendants = true) {},
        leading = { Icon(icon, stringResource(spoken), tint = tint, modifier = Modifier.size(22.dp)) },
    )
}

/** How much of the text outside the rules changed; null when none did. */
@Composable
private fun PrivacyPolicyChanges.wording(): String? {
    if (onlyMoved) return stringResource(R.string.policy_only_moved)
    return listOfNotNull(
        if (addedLines > 0) stringResource(R.string.policy_diff_added_count, addedLines) else null,
        if (removedLines > 0) stringResource(R.string.policy_diff_removed_count, removedLines) else null,
    ).joinToString(" · ").ifEmpty { null }
}

/** Every changed line between two texts of a policy. */
@Composable
private fun PolicyLines(before: String, after: String, back: () -> Unit) {
    val comparison = rememberPolicyComparison(before, after)
    GatewaySettingsScaffold(stringResource(R.string.policy_line_by_line), back) { modifier ->
        LazyColumn(modifier, contentPadding = PaddingValues(OmSpacing.lg)) { policyDiff(comparison) }
    }
}

/** The levels and connections the policy reviews answers for. Saving waits until the owner can see them. */
@Composable
private fun AffectedAccess(state: PrivacyPolicyUiState, onRetry: () -> Unit) {
    val overview = state.overview
    val familyId = state.familyId
    val access = remember(overview, familyId) { if (overview == null || familyId == null) null else PrivacyPolicyAffectedAccess.of(overview, familyId) }
    GroupedSection(stringResource(R.string.policy_affected_title), stringResource(R.string.policy_review_affects).takeIf { access?.isEmpty == false }) {
        when {
            access != null -> {
                if (access.isEmpty) NoteRow(stringResource(R.string.policy_affected_none))
                access.levels.forEach { level ->
                    GroupedRow(
                        level.name,
                        if (level.users.isEmpty()) stringResource(R.string.policy_affected_level_unused)
                        else stringResource(R.string.policy_affected_level, ListFormatter.getInstance(LocalConfiguration.current.locales[0]).format(level.users)),
                    )
                }
                access.connections.forEach { GroupedRow(it, stringResource(R.string.policy_affected_connection)) }
            }
            state.loadingAccess -> WaitingRow(stringResource(R.string.policy_affected_checking))
            else -> {
                NoteRow(stringResource(R.string.policy_affected_error), Tone.DANGER)
                ActionRow(stringResource(R.string.access_action_try_again), onClick = onRetry)
            }
        }
    }
}
