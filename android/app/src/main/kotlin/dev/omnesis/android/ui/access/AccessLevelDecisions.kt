// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.transport.dto.*

/** Which of Answer, Direct and Notes the level allows. [requiredAnswer] holds Answer on for an agent that cannot work without it. */
@Composable
internal fun AccessPermissionsQuestion(draft: AccessLevelDraft, overview: AccessOverview, requiredAnswer: Boolean = false, update: (AccessLevelDraft) -> Unit) {
    AccessOptions {
        ACCESS_CAPABILITIES.forEach { cap ->
            AccessToggleChoice(cap.title, cap.explanation, draft.rule(cap) != null, cap.warning, locked = requiredAnswer && cap == AccessCapability.ANSWER) { update(draft.enabled(cap, it, overview)) }
        }
        if (requiredAnswer) AccessDetailText(stringResource(R.string.access_decision_answer_required))
    }
}

/**
 * A name the gateway stores, with the reason a typed name cannot be used; an empty field states none. [taken]
 * outlines a name the gateway refused, whose refusal the screen states above the field.
 */
@Composable
internal fun AccessNameField(value: String, label: String, error: String?, taken: Boolean = false, change: (String) -> Unit) {
    val shown = error?.takeIf { value.isNotBlank() }
    AccessTextField(value, change, label = label, enabled = LocalAccessEditingEnabled.current, error = shown, invalid = shown != null || taken)
}

/** The level's name. */
@Composable
internal fun AccessNameField(draft: AccessLevelDraft, overview: AccessOverview, update: (AccessLevelDraft) -> Unit, taken: Boolean = false) {
    AccessNameField(draft.name, ACCESS_LEVEL_NAME_LABEL, draft.nameError(overview), taken) { update(draft.copy(name = it)) }
}

/** The accounts a rule can name: every connected account, then those it still names although no source reports them. */
private fun accountInventory(rule: AccessGrantRule, overview: AccessOverview, nameFor: (String) -> String?): List<AccessSourceInstance> =
    accountIds(overview, listOf(rule)).map { id -> overview.sources.firstOrNull { it.id == id } ?: disconnectedAccount(id, nameFor) }

/** The pill that states what one capability reads from an account. */
@Composable
private fun AccountStatus(allowed: Boolean, policy: SourceFilter?) {
    if (allowed) AccessPill(scopePolicySummary(policy), scopePolicyTone(policy))
    else AccessPill(NOT_SHARED, AccessPillTone.OUTLINE)
}

/** The accounts one capability reads, each ticked or not, with "Change" opening the account's filter. */
@Composable
internal fun AccessDataQuestion(
    draft: AccessLevelDraft, overview: AccessOverview, capability: AccessCapability,
    iconFor: (String) -> SourceIconModel, nameFor: (String) -> String?, update: (AccessLevelDraft) -> Unit,
    filter: (AccessSourceInstance, AccessCapability) -> Unit,
) {
    val colors = AccessUi.colors
    val rule = draft.rule(capability) ?: return
    val authoring = overview.sourceFilters?.enabled
    val known = draft.knownSourceIds(overview)
    val selection = AccessSourceSelectionState.from(rule.sources, known)
    val sources = accountInventory(rule, overview, nameFor)
    var query by remember(capability) { mutableStateOf("") }
    val visible = visibleAccounts(sources, query)
    val editing = LocalAccessEditingEnabled.current
    fun choose(next: AccessSourceSelectionState) { update(draft.setBoundary(next.boundary(known), capability, authoring)) }
    fun permitted(next: AccessSourceSelectionState) = draft.canSetBoundary(next.boundary(known), capability, authoring)
    Column {
        if (sources.isEmpty()) AccessNotice(stringResource(R.string.access_decision_no_accounts))
        else {
            AccessTextField(query, { query = it }, label = stringResource(R.string.access_decision_search_sources), enabled = editing, search = true); AccessGap(8.dp)
            // The bulk actions reach the accounts the search shows.
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                val all = selection.settingAll(visible, true)
                val none = selection.settingAll(visible, false)
                Text(stringResource(R.string.access_decision_allowed_count, sources.count { selection.allows(it.id) }, sources.size), style = AccessType.RowSecondary, color = colors.secondary, modifier = Modifier.weight(1f))
                AccessTextAction(stringResource(R.string.access_decision_allow_all), enabled = editing && permitted(all), alignment = Alignment.CenterEnd) { choose(all) }
                AccessTextAction(stringResource(R.string.access_decision_block_all), enabled = editing && permitted(none), alignment = Alignment.CenterEnd) { choose(none) }
            }
            AccessDivider()
            if (visible.isEmpty()) Text(stringResource(R.string.access_decision_no_match), style = AccessType.Subtitle, color = colors.secondary, modifier = Modifier.padding(top = 14.dp))
        }
        val change = stringResource(R.string.access_action_change)
        visible.forEachIndexed { index, source ->
            val allowed = selection.allows(source.id)
            val policy = rule.scopePolicies.firstOrNull { it.sourceId == source.id }
            val next = selection.setAllowed(source.id, !allowed)
            val name = source.accountName(nameFor)
            val filterable = (allowed && authoring == true && source.filterable) || policy != null
            // An account that is no longer connected can be taken out of the level, but not put back in.
            AccessAccountRow(name, accessSourceIcon(source, iconFor), last = index == visible.lastIndex, checked = allowed,
                enabled = editing && (source.available || allowed) && permitted(next), onToggle = { choose(next) },
                action = change.takeIf { filterable }, actionDescription = stringResource(R.string.access_decision_change_account, name.source, capability.title), onAction = { filter(source, capability) }) {
                AccountStatus(allowed, policy)
            }
        }
    }
    if (authoring != true && rule.scopePolicies.isNotEmpty()) {
        AccessGap(16.dp)
        AccessNotice(stringResource(R.string.access_decision_filters_locked))
    }
}

/** The accounts a rule allows, read and not chosen from: each with the pill that states its content. */
@Composable
internal fun AccessAccountList(rule: AccessGrantRule, overview: AccessOverview, iconFor: (String) -> SourceIconModel, nameFor: (String) -> String?) {
    val listed = accountInventory(rule, overview, nameFor).filter { sourceAllowed(rule.sources, it.id) }
    if (listed.isEmpty()) Text(stringResource(R.string.access_decision_no_accounts_selected), style = AccessType.RowSecondary, color = AccessUi.colors.secondary)
    Column {
        listed.forEachIndexed { index, source ->
            AccessAccountRow(source.accountName(nameFor), accessSourceIcon(source, iconFor), last = index == listed.lastIndex) {
                AccountStatus(true, rule.scopePolicies.firstOrNull { it.sourceId == source.id })
            }
        }
    }
}

/**
 * Direct beside Answer, on a new level and a saved one alike: use Answer's sources and filters, which are then
 * listed as they stand, or choose Direct's own accounts on the same screen. Leaving the link restores the list
 * this draft had before linking, or starts from a copy of Answer's.
 */
@Composable
internal fun AccessDirectQuestion(
    draft: AccessLevelDraft, overview: AccessOverview, iconFor: (String) -> SourceIconModel, nameFor: (String) -> String?,
    update: (AccessLevelDraft) -> Unit, filter: (AccessSourceInstance, AccessCapability) -> Unit,
) {
    val answer = draft.rule(AccessCapability.ANSWER) ?: return
    val authoring = overview.sourceFilters?.enabled
    AccessOptions {
        AccessChoice(DIRECT_SAME_AS_ANSWER_LABEL, null, draft.directSameAsAnswer, enabled = draft.directSameAsAnswer || draft.canCopyAnswer(authoring)) { update(draft.withDirectSameAsAnswer(true, authoring)) }
        AccessChoice(DIRECT_OWN_LIST_LABEL, null, !draft.directSameAsAnswer) { update(draft.withDirectSameAsAnswer(false, authoring)) }
    }
    AccessGap(20.dp)
    if (draft.directSameAsAnswer) AccessAccountList(answer, overview, iconFor, nameFor)
    else AccessDataQuestion(draft, overview, AccessCapability.DIRECT, iconFor, nameFor, update, filter)
}

/**
 * The controls of one decision of an access level, below its question. The level editor and the approval of a new
 * level both draw every decision through this, so a decision looks and behaves the same in both. [requiredAnswer]
 * holds Answer on for an agent that cannot work without it. The overview and the review are drawn by each flow.
 */
@Composable
internal fun AccessLevelDecisionControls(
    page: AccessLevelPage, draft: AccessLevelDraft, overview: AccessOverview,
    iconFor: (String) -> SourceIconModel, nameFor: (String) -> String?, readPolicy: ((String) -> Unit)?,
    update: (AccessLevelDraft) -> Unit, filter: (AccessSourceInstance, AccessCapability) -> Unit, requiredAnswer: Boolean = false,
) {
    when (page) {
        AccessLevelPage.NAME -> AccessNameField(draft, overview, update)
        AccessLevelPage.PERMISSIONS -> AccessPermissionsQuestion(draft, overview, requiredAnswer, update)
        AccessLevelPage.ANSWER_DATA -> AccessDataQuestion(draft, overview, AccessCapability.ANSWER, iconFor, nameFor, update, filter)
        // Beside Answer, Direct data asks first whether Direct follows Answer, as a new level's step does.
        AccessLevelPage.DIRECT_CHOICE, AccessLevelPage.DIRECT_DATA ->
            if (draft.rule(AccessCapability.ANSWER) != null) AccessDirectQuestion(draft, overview, iconFor, nameFor, update, filter)
            else AccessDataQuestion(draft, overview, AccessCapability.DIRECT, iconFor, nameFor, update, filter)
        AccessLevelPage.FUTURE -> AccessFutureQuestion(draft, overview, update)
        AccessLevelPage.RELEASE -> AccessReleaseQuestion(draft, overview, readPolicy = readPolicy, update = update)
        AccessLevelPage.WATCHES -> AccessWatchesChoice(draft, update)
        AccessLevelPage.AGENT_APP -> AccessAgentAppApprovalsChoice(draft, update)
        AccessLevelPage.OVERVIEW, AccessLevelPage.REVIEW -> Unit
    }
}

/** Whether each reading permission takes in sources connected later. A linked Direct follows Answer. */
@Composable
internal fun AccessFutureQuestion(draft: AccessLevelDraft, overview: AccessOverview, update: (AccessLevelDraft) -> Unit) {
    val linked = draft.directLinked
    val capabilities = if (linked) listOf(AccessCapability.ANSWER) else draft.readingCapabilities
    capabilities.forEachIndexed { index, cap ->
        val rule = draft.rule(cap) ?: return@forEachIndexed
        val known = draft.knownSourceIds(overview)
        val value = AccessSourceSelectionState.from(rule.sources, known)
        fun set(allowed: Boolean) { if (allowed != value.futureSourcesAllowed) update(draft.setBoundary(value.setFutureSourcesAllowed(allowed, known).boundary(known), cap, overview.sourceFilters?.enabled)) }
        if (index > 0) AccessGap(AccessUi.SectionGap)
        AccessSectionHeading(if (linked) stringResource(R.string.access_decision_answer_and_direct) else cap.title)
        AccessGap(AccessUi.HeadingGap)
        AccessOptions {
            AccessChoice(stringResource(R.string.access_decision_future_blocked), stringResource(R.string.access_decision_future_blocked_detail), !value.futureSourcesAllowed) { set(false) }
            AccessChoice(stringResource(R.string.access_decision_future_allowed), stringResource(R.string.access_decision_future_allowed_detail), value.futureSourcesAllowed) { set(true) }
        }
    }
}

/** How answers leave: reviewed by a chosen privacy policy, or released as they are. [readPolicy] opens the chosen policy's text where a screen can show it. */
@Composable
internal fun AccessReleaseQuestion(draft: AccessLevelDraft, overview: AccessOverview, readPolicy: ((String) -> Unit)? = null, update: (AccessLevelDraft) -> Unit) {
    val answer = draft.rule(AccessCapability.ANSWER) ?: return
    val reviewed = draft.requireAnswerPolicySelection || answer.release?.mode == AccessAnswerReleaseMode.REVIEWED
    val chosen = answer.release?.policyFamilyId?.takeIf { answer.release?.mode == AccessAnswerReleaseMode.REVIEWED && !draft.requireAnswerPolicySelection }
    AccessOptions {
        AccessChoice(stringResource(R.string.access_decision_release_reviewed), stringResource(R.string.access_decision_release_reviewed_detail), reviewed) {
            if (!reviewed) {
                val family = overview.startingPolicyId
                update(if (family == null) draft.copy(requireAnswerPolicySelection = true) else draft.setRule(answer.copy(release = AccessAnswerRelease.reviewed(family))).copy(requireAnswerPolicySelection = false))
            }
        }
        if (reviewed) {
            if (overview.policyFamilies.isEmpty()) AccessNotice(stringResource(R.string.access_decision_no_policy))
            else PolicyPicker(overview.policyFamilies, chosen) { family -> update(draft.setRule(answer.copy(release = AccessAnswerRelease.reviewed(family))).copy(requireAnswerPolicySelection = false)) }
            if (chosen != null && overview.policyFamilies.none { it.id == chosen }) AccessNotice(stringResource(R.string.access_decision_policy_unpublished))
            else if (chosen != null && readPolicy != null) AccessTextAction(stringResource(R.string.access_decision_read_policy)) { readPolicy(chosen) }
        }
        AccessChoice(stringResource(R.string.access_decision_release_unreviewed), stringResource(R.string.access_decision_release_unreviewed_detail), !reviewed) {
            update(draft.setRule(answer.copy(release = AccessAnswerRelease.unreviewed())).copy(requireAnswerPolicySelection = false))
        }
    }
}

/** Keep the off choice available even when a narrower Answer invalidates a saved grant. */
@Composable
private fun AccessWatchesChoice(draft: AccessLevelDraft, update: (AccessLevelDraft) -> Unit) {
    val allowed = draft.answerReadsEverySource
    AccessOptions {
        AccessDetailText(stringResource(if (allowed) R.string.access_flow_watches_detail else R.string.access_flow_watches_blocked_detail))
        WATCH_APPROVAL_OPTIONS.forEach { option ->
            AccessChoice(option.title, option.detail, draft.watches == option.value, enabled = allowed || option.value == AccessWatchApproval.OFF) {
                update(draft.withWatches(option.value))
            }
        }
    }
}

/**
 * Where Answer's connections may ask for an approval inside the agent's own app, and what they show there while
 * anything asks at all. Choosing never changes what Answer reads.
 */
@Composable
private fun AccessAgentAppApprovalsChoice(draft: AccessLevelDraft, update: (AccessLevelDraft) -> Unit) {
    val approvals = draft.agentAppApprovals
    fun set(changed: AccessAgentAppApprovals) = update(draft.withAgentAppApprovals(changed))
    AccessOptions {
        AccessSwitchChoice(stringResource(R.string.access_flow_agent_app_cards), stringResource(R.string.access_flow_agent_app_cards_detail), approvals.cards) { set(approvals.copy(cards = it)) }
        AccessSwitchChoice(stringResource(R.string.access_flow_agent_app_terminal), stringResource(R.string.access_flow_agent_app_terminal_detail), approvals.terminal) { set(approvals.copy(terminal = it)) }
    }
    if (!approvals.asksInApp) return
    AccessGap(AccessUi.SectionGap)
    AccessSectionHeading(stringResource(R.string.access_flow_agent_app_show))
    AccessGap(AccessUi.HeadingGap)
    AccessOptions {
        AccessChoice(stringResource(R.string.access_flow_agent_app_show_answer), null, approvals.show == AccessAgentAppShow.ANSWER) { set(approvals.copy(show = AccessAgentAppShow.ANSWER)) }
        AccessChoice(stringResource(R.string.access_flow_agent_app_show_link), null, approvals.show == AccessAgentAppShow.LINK) { set(approvals.copy(show = AccessAgentAppShow.LINK)) }
    }
}

/** The privacy policy that reviews answers, shown as a field that opens the published policies. */
@Composable
private fun PolicyPicker(families: List<AccessPolicyFamilySummary>, chosen: String?, choose: (String) -> Unit) {
    val colors = AccessUi.colors
    val editing = LocalAccessEditingEnabled.current
    var open by remember { mutableStateOf(false) }
    val name = families.firstOrNull { it.id == chosen }?.name
    val description = stringResource(R.string.access_decision_policy_field, name ?: stringResource(R.string.access_decision_policy_none))
    Box {
        Row(Modifier.fillMaxWidth().height(52.dp).clip(RoundedCornerShape(12.dp)).background(colors.surface)
            .clickable(enabled = editing, role = Role.DropdownList, onClickLabel = stringResource(R.string.access_decision_policy_choose_label)) { open = true }
            .padding(horizontal = 16.dp).semantics { contentDescription = description },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(name ?: stringResource(R.string.access_decision_policy_placeholder), style = AccessType.RowTitle.copy(fontWeight = FontWeight.Normal), color = if (name != null) colors.primary else colors.muted,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = colors.secondary, modifier = Modifier.size(22.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            families.forEach { family -> DropdownMenuItem(text = { Text(family.name) }, onClick = { choose(family.id); open = false }) }
        }
    }
}
