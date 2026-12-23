// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.common.TimeFormat

/**
 * The agents of the host a connection is bound to: each one's access level for the person it acts for, each
 * person's default for the agents not named, and where the host receives watch firings.
 */
@Composable
internal fun AccessHostPage(state: AccessConnectionState, connection: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit, now: Long) {
    val binding = state.binding
    // Pinned: a change near the end of a long page must not report where its reader cannot see it.
    val outcome: (@Composable () -> Unit)? = when {
        state.busy -> { { AccessProgressLine(stringResource(R.string.access_state_saving)) } }
        state.problem != null -> { { AccessNotice(state.problem.text(), error = true) } }
        state.notice != null -> { { AccessDone(state.notice.text()) } }
        else -> null
    }
    AccessPage(stringResource(R.string.access_host_title), stringResource(R.string.access_action_back), back, enabled = !state.busy, footer = outcome.takeIf { binding != null }) {
        if (binding == null) {
            if (state.busy) AccessProgressLine(stringResource(R.string.access_state_loading))
            return@AccessPage
        }
        AccessQuestionHeader(connection.name, subtitle = binding.issuer)
        AccessGap(16.dp)
        if (binding.expired) {
            AccessPill(stringResource(R.string.access_conn_expired), AccessPillTone.DANGER)
            AccessGap(8.dp)
            AccessDetailText(stringResource(R.string.access_host_expired_detail))
        } else connection.level?.let { AccessDetailText(stringResource(R.string.access_host_ceiling, it.name)) }
        AccessGap(14.dp)
        AccessSecondaryButton(stringResource(R.string.access_host_edit), enabled = !state.busy) { actions.show(AccessConnectionState.Page.BIND) }
        binding.people.forEach { key(it.person) { HostPerson(state, binding, it, connection.level?.name, actions) } }
        if (!binding.expired) {
            NewAgentForm(state, actions)
            if (state.levels.isNotEmpty()) NewDefaultForm(state, actions)
        }
        AccessHookSection(state, locked = binding.expired, actions, now)
    }
    state.fallback?.let { DefaultWouldApplyDialog(it, actions) }
}

@Composable
private fun HostPerson(state: AccessConnectionState, binding: AccessHostBinding, entry: AccessHostPerson, ceiling: String?, actions: AccessConnectionActions) {
    val colors = AccessUi.colors
    AccessGap(AccessUi.SectionGap)
    AccessSectionHeading(entry.person)
    entry.agents.forEachIndexed { index, agent ->
        AccessRow(last = index == entry.agents.lastIndex && !entry.offersDefault) {
            Column(Modifier.weight(1f)) {
                Text(agent.agent, style = AccessType.RowTitle.copy(fontFamily = FontFamily.Monospace), color = colors.primary)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    AccessLevelMenu(
                        stringResource(R.string.access_host_agent_level, agent.agent, agent.person),
                        binding.offeredLevels(state.levels, agent.levelId), AccessLevelPick.of(agent.levelId), enabled = !state.busy,
                    ) { actions.setAgent(agent.person, agent.agent, it.levelId) }
                    AccessTextAction(stringResource(R.string.access_conn_remove), enabled = !state.busy, danger = true, alignment = Alignment.CenterEnd, description = stringResource(R.string.access_filter_remove_item, agent.agent)) {
                        actions.removeAgent(agent)
                    }
                }
                if (agent.beyondConnection == true) BeyondConnection(ceiling)
            }
        }
    }
    if (entry.offersDefault) AccessRow(last = true) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.access_host_default), style = AccessType.RowTitle, color = colors.primary)
            AccessLevelMenu(
                stringResource(R.string.access_host_default_level, entry.person),
                binding.offeredLevels(state.levels, entry.other?.levelId), AccessLevelPick.of(entry.other?.levelId), enabled = !state.busy,
            ) { actions.setDefault(entry.person, it.levelId) }
            AccessDetailText(stringResource(R.string.access_host_default_detail, entry.person))
            if (entry.other?.beyondConnection == true) BeyondConnection(ceiling)
        }
    }
}

@Composable
private fun BeyondConnection(ceiling: String?) = AccessDetailText(
    if (ceiling != null) stringResource(R.string.access_host_beyond, ceiling) else stringResource(R.string.access_host_beyond_unnamed),
)

/** Names an agent before it calls: a level for it, or no access. */
@Composable
private fun NewAgentForm(state: AccessConnectionState, actions: AccessConnectionActions) {
    var person by remember { mutableStateOf("") }
    var agent by remember { mutableStateOf("") }
    var pick by remember { mutableStateOf<AccessLevelPick>(AccessLevelPick.Unchosen) }
    val name = hostAgentName(agent)
    AccessGap(AccessUi.SectionGap)
    AccessSectionHeading(stringResource(R.string.access_host_name_agent))
    AccessGap(AccessUi.HeadingGap)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        AccessTextField(person, { person = it }, stringResource(R.string.access_host_person), enabled = !state.busy)
        AccessTextField(agent, { agent = it }, stringResource(R.string.access_host_agent), enabled = !state.busy, error = if (agent.isNotEmpty() && name == null) stringResource(R.string.access_host_agent_shape) else null)
        AccessLevelMenu(stringResource(R.string.access_host_new_agent_level), state.levels, pick, enabled = !state.busy) { pick = it }
        AccessSecondaryButton(stringResource(R.string.access_action_save), enabled = !state.busy && person.isNotBlank() && name != null && pick != AccessLevelPick.Unchosen) {
            name?.let { actions.setAgent(person.trim(), it, pick.levelId) { agent = ""; pick = AccessLevelPick.Unchosen } }
        }
    }
}

/** Sets the default of a person no agent is listed for yet. */
@Composable
private fun NewDefaultForm(state: AccessConnectionState, actions: AccessConnectionActions) {
    var person by remember { mutableStateOf("") }
    var pick by remember { mutableStateOf<AccessLevelPick>(AccessLevelPick.Unchosen) }
    AccessGap(AccessUi.SectionGap)
    AccessSectionHeading(stringResource(R.string.access_host_new_default))
    AccessGap(AccessUi.HeadingGap)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        AccessTextField(person, { person = it }, stringResource(R.string.access_filter_address_email), enabled = !state.busy)
        AccessLevelMenu(stringResource(R.string.access_host_new_default_level), state.levels, pick, enabled = !state.busy, offersDenied = false) { pick = it }
        AccessSecondaryButton(stringResource(R.string.access_host_set_default), enabled = !state.busy && isPersonEmail(person) && pick.levelId != null) {
            actions.setDefault(person.trim(), pick.levelId) { person = ""; pick = AccessLevelPick.Unchosen }
        }
    }
}

/** Removing an agent would hand it its person's default: the owner says whether that is meant. */
@Composable
private fun DefaultWouldApplyDialog(agent: AccessHostBinding.Agent, actions: AccessConnectionActions) {
    AccessDialog(
        title = stringResource(R.string.access_host_fallback_title), confirm = stringResource(R.string.access_action_cancel),
        onConfirm = actions::dismissFallback, onDismiss = actions::dismissFallback,
    ) {
        AccessDetailText(stringResource(R.string.access_host_fallback_body, agent.person, agent.agent))
        AccessGap(16.dp)
        AccessSecondaryButton(stringResource(R.string.access_host_fallback_use)) { actions.removeAgent(agent, acceptingDefault = true) }
        AccessGap(10.dp)
        val denied = agent.levelId == null
        AccessDestructiveButton(stringResource(if (denied) R.string.access_host_fallback_keep else R.string.access_host_fallback_deny)) {
            actions.dismissFallback()
            if (!denied) actions.setAgent(agent.person, agent.agent, null)
        }
    }
}

/**
 * Binds a connection to an agent host, changes the host it is bound to, or unbinds it. The host's published
 * keys can be read first, before anything depends on them.
 */
@Composable
internal fun AccessHostBindingPage(state: AccessConnectionState, connection: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit) {
    val binding = state.binding
    // An address the gateway no longer lists stays a choice for the binding that names it.
    val audiences = (listOfNotNull(binding?.audience?.takeIf { it !in state.hosts?.audiences.orEmpty() }) + state.hosts?.audiences.orEmpty())
    var issuer by remember { mutableStateOf(binding?.issuer.orEmpty()) }
    var audience by remember { mutableStateOf(binding?.audience ?: audiences.firstOrNull().orEmpty()) }
    var unbinding by remember { mutableStateOf(false) }
    val changesHost = binding != null && (issuerOrigin(issuer) != binding.issuer || audience != binding.audience)
    val ready = issuer.isNotBlank() && audience.isNotEmpty() && (binding == null || changesHost)
    AccessTaskScaffold(
        title = connection.name, question = stringResource(R.string.access_host_title), subtitle = stringResource(R.string.access_host_explanation),
        primary = stringResource(if (state.busy) R.string.access_state_saving else if (binding == null) R.string.access_host_bind else R.string.access_action_save),
        enabled = ready && !state.busy, onPrimary = { actions.bindHost(issuer, audience) },
        leading = stringResource(R.string.access_action_cancel), onLeading = back, busy = state.busy,
    ) {
        AccessSectionHeading(stringResource(R.string.access_host_issuer))
        AccessGap(AccessUi.HeadingGap)
        AccessTextField(issuer, { issuer = it; actions.clearCheck() }, "https://agents.example.com", enabled = !state.busy)
        AccessGap(8.dp)
        AccessDetailText(stringResource(R.string.access_host_issuer_detail))
        AccessGap(12.dp)
        AccessSecondaryButton(stringResource(R.string.access_host_check), enabled = !state.busy && issuer.isNotBlank()) { actions.checkHost(issuer) }
        state.check?.let { AccessGap(10.dp); if (it.ok) AccessDone(it.message.text()) else AccessProblem(it.message.text()) }
        AccessGap(AccessUi.SectionGap)
        AccessSectionHeading(stringResource(R.string.access_host_audience))
        AccessGap(AccessUi.HeadingGap)
        AccessOptions { audiences.forEach { AccessChoice(it, null, it == audience, enabled = !state.busy) { audience = it } } }
        AccessGap(8.dp)
        AccessDetailText(stringResource(if (audiences.isEmpty()) R.string.access_host_no_audience else R.string.access_host_audience_detail))
        if (changesHost) { AccessGap(16.dp); AccessProblem(stringResource(R.string.access_host_change_warning)) }
        state.problem?.let { AccessGap(12.dp); AccessProblem(it.text()) }
        if (binding != null) {
            AccessGap(AccessUi.SectionGap)
            AccessDestructiveButton(stringResource(R.string.access_host_unbind_ask), enabled = !state.busy) { unbinding = true }
        }
    }
    if (unbinding) AccessDialog(
        title = stringResource(R.string.access_host_title), body = stringResource(R.string.access_host_unbind_body, connection.name),
        confirm = stringResource(R.string.access_host_unbind), dismiss = stringResource(R.string.access_host_keep), destructive = true,
        onConfirm = { unbinding = false; actions.unbindHost() }, onDismiss = { unbinding = false },
    )
}

/**
 * Where a connection's host receives the watch firings of its agents that registered no webhook of their own.
 * Offered while Watches is on; with it off, a hook set before is shown so it can be removed. An expired
 * connection's hook is only looked at, which [locked] says.
 */
@Composable
private fun AccessHookSection(state: AccessConnectionState, locked: Boolean, actions: AccessConnectionActions, now: Long) {
    val hook = state.hook.hook
    if (!state.hook.available || (!state.watches && hook == null)) return
    val enabled = !state.busy && !locked
    var editing by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var removing by remember { mutableStateOf(false) }
    AccessGap(AccessUi.SectionGap)
    AccessSectionHeading(stringResource(R.string.access_hook_title))
    AccessGap(AccessUi.HeadingGap)
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (hook != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(hook.url, style = AccessType.RowSecondary.copy(fontFamily = FontFamily.Monospace), color = AccessUi.colors.primary, modifier = Modifier.weight(1f))
            if (hook.suspended == true) AccessPill(stringResource(R.string.access_hook_suspended), AccessPillTone.DANGER)
        }
        when {
            hook != null && !state.watches -> AccessDetailText(stringResource(R.string.access_hook_watches_off))
            hook != null && !editing -> {
                hook.facts { TimeFormat.relative(it, now) }.forEach { AccessDetailText(it.text()) }
                AccessSecondaryButton(stringResource(R.string.access_hook_send_test), enabled) { actions.testHook(hook) }
                AccessSecondaryButton(stringResource(if (hook.suspended == true) R.string.access_hook_resume else R.string.access_hook_change), enabled) { address = hook.url; editing = true }
                AccessSecondaryButton(stringResource(R.string.access_hook_new_secret), enabled) { actions.rotateHook() }
            }
            else -> {
                if (hook == null) AccessDetailText(stringResource(R.string.access_hook_explanation))
                AccessTextField(address, { address = it }, stringResource(R.string.access_hook_address), enabled = enabled)
                AccessSecondaryButton(stringResource(if (hook == null) R.string.access_hook_set else R.string.access_action_save), enabled && address.isNotBlank()) {
                    actions.setHook(address) { editing = false; address = "" }
                }
                if (hook != null) AccessSecondaryButton(stringResource(R.string.access_action_cancel)) { editing = false }
            }
        }
        if (hook != null && !editing) AccessDestructiveButton(stringResource(R.string.access_conn_remove), enabled) { removing = true }
        state.hook.secret?.let { secret ->
            AccessCopyBox(secret, stringResource(R.string.access_hook_secret))
            AccessDetailText(stringResource(R.string.access_hook_secret_detail))
            AccessSecondaryButton(stringResource(R.string.access_action_done)) { actions.putAwaySecret() }
        }
    }
    if (removing) AccessDialog(
        title = stringResource(R.string.access_hook_remove_title), body = stringResource(R.string.access_hook_remove_body),
        confirm = stringResource(R.string.access_hook_remove), dismiss = stringResource(R.string.access_action_cancel), destructive = true,
        onConfirm = { removing = false; actions.removeHook() }, onDismiss = { removing = false },
    )
}
