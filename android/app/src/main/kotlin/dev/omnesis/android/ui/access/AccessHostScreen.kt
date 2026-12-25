// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.layout.*
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.settings.gateway.BarAction
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.SaveAction
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow

/**
 * The agents of the host a connection is bound to: each one's access level for the person it acts for, each
 * person's default for the agents not named, and where the host receives watch firings.
 */
@Composable
internal fun AccessHostPage(state: AccessConnectionState, connection: AccessConnectionDetail, actions: AccessConnectionActions, back: () -> Unit, now: Long) {
    val binding = state.binding
    val enabled = !state.busy
    GatewaySettingsPage(stringResource(R.string.access_host_title), back, bottomBar = { if (binding != null) HostOutcome(state) }) {
        if (binding == null) {
            if (state.busy) GroupedSection { WaitingRow(stringResource(R.string.access_state_loading)) }
            return@GatewaySettingsPage
        }
        PageHeader(connection.name, detail = hostAbout(binding, connection.level?.name)) {
            if (binding.expired) StatusLine(stringResource(R.string.access_conn_expired), OmTheme.colors.danger)
        }
        binding.people.forEach { key(it.person) { HostPerson(state, it, connection.level?.name, actions) } }
        if (!binding.expired) GroupedSection {
            ActionRow(stringResource(R.string.access_host_name_ask), enabled = enabled) { actions.open(AccessHostChange.Agent()) }
            if (state.levels.isNotEmpty()) ActionRow(stringResource(R.string.access_host_default_ask), enabled = enabled) { actions.open(AccessHostChange.Fallback()) }
        }
        GroupedSection {
            if (state.hook.available && (state.watches || state.hook.hook != null)) {
                val suspended = state.hook.hook?.suspended == true
                GroupedRow(
                    stringResource(R.string.access_hook_title), hookSummary(state.hook.hook, now).text(), captionColor = OmTheme.colors.danger.takeIf { suspended },
                    enabled = enabled, opensPage = true,
                ) { actions.show(AccessConnectionState.Page.HOOK) }
            }
            ActionRow(stringResource(R.string.access_host_edit), enabled = enabled) { actions.show(AccessConnectionState.Page.BIND) }
        }
    }
}

/** What the last change did. Pinned: a change near the end of a long page must not report where its reader cannot see it. */
@Composable
private fun HostOutcome(state: AccessConnectionState) {
    if (!state.busy && state.problem == null && state.notice == null) return
    Box(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md).semantics { liveRegion = LiveRegionMode.Polite }) {
        when {
            state.busy -> Note(stringResource(R.string.access_state_saving))
            state.problem != null -> Note(state.problem.text(), Tone.DANGER)
            state.notice != null -> Note(state.notice.text(), Tone.SUCCESS)
        }
    }
}

@Composable
private fun hostAbout(binding: AccessHostBinding, ceiling: String?): String {
    val about = if (binding.expired) stringResource(R.string.access_host_expired_detail) else ceiling?.let { stringResource(R.string.access_host_ceiling, it) }
    return listOfNotNull(binding.issuer, about).joinToString("\n")
}

private fun hookSummary(hook: AccessConnectionHook?, now: Long): AccessWords = when {
    hook == null -> accessWords(R.string.access_hook_not_set)
    hook.suspended == true -> accessWords(R.string.access_hook_suspended)
    else -> hook.lastDeliveryAt?.let { accessWords(R.string.access_hook_last_delivery, TimeFormat.relative(it, now)) } ?: accessWords(R.string.access_hook_nothing_delivered)
}

@Composable
private fun HostPerson(state: AccessConnectionState, entry: AccessHostPerson, ceiling: String?, actions: AccessConnectionActions) = GroupedSection(entry.person) {
    entry.agents.forEach { agent ->
        GroupedRow(
            hostAgentShortName(agent.agent), hostLevelLine(state, agent.levelId, agent.beyondConnection == true, ceiling),
            enabled = !state.busy, opensPage = true,
        ) { actions.open(AccessHostChange.Agent(entry, agent)) }
    }
    if (entry.offersDefault) GroupedRow(
        stringResource(R.string.access_host_default), hostLevelLine(state, entry.other?.levelId, entry.other?.beyondConnection == true, ceiling),
        enabled = !state.busy, opensPage = true,
    ) { actions.open(AccessHostChange.Fallback(entry.person, entry.other?.levelId)) }
}

@Composable
private fun hostLevelLine(state: AccessConnectionState, levelId: String?, beyond: Boolean, ceiling: String?): String {
    val level = levelId?.let(state::levelName) ?: stringResource(R.string.access_host_no_access)
    if (!beyond) return level
    return level + "\n" + if (ceiling != null) stringResource(R.string.access_host_beyond, ceiling) else stringResource(R.string.access_host_beyond_unnamed)
}

/** Chooses the access level of one agent, or of a person's other agents, and removes an agent. */
@Composable
internal fun AccessHostChangePage(state: AccessConnectionState, change: AccessHostChange, actions: AccessConnectionActions, back: () -> Unit) {
    val binding = state.binding ?: return
    val original = change.pick
    var person by remember(change) { mutableStateOf(change.person.orEmpty()) }
    var agent by remember(change) { mutableStateOf(change.agentName.orEmpty()) }
    var pick by remember(change) { mutableStateOf(original) }
    val existing = (change as? AccessHostChange.Agent)?.agent
    val isAgent = change is AccessHostChange.Agent
    val isNew = original == AccessLevelPick.Unchosen
    val name = hostAgentName(agent)
    val named = if (isAgent) person.isNotBlank() && name != null else !isNew || isPersonEmail(person)
    val title = when {
        existing != null -> hostAgentShortName(existing.agent)
        isAgent -> stringResource(R.string.access_host_name_agent)
        isNew -> stringResource(R.string.access_host_new_default)
        else -> stringResource(R.string.access_host_default)
    }
    GatewaySettingsPage(if (existing != null) stringResource(R.string.access_host_agent) else title, back, actions = {
        SaveAction(named && pick != original, state.busy) {
            if (!isAgent) actions.setDefault(person.trim(), pick.levelId) else name?.let { actions.setAgent(person.trim(), it, pick.levelId) }
        }
    }) {
        when {
            existing != null -> PageHeader(title, detail = stringResource(R.string.access_host_acting_for, person))
            !isNew -> PageHeader(person, detail = stringResource(R.string.access_host_default_about, person))
        }
        AccessProblemGroup(state.problem)
        if (isNew) GroupedSection(
            stringResource(if (isAgent) R.string.access_host_agent else R.string.access_filter_address_email),
            stringResource(if (isAgent) R.string.access_host_new_agent_help else R.string.access_host_new_default_help),
        ) {
            AccessFieldRow(
                person, { person = it }, stringResource(if (isAgent) R.string.access_host_person else R.string.access_filter_address_email),
                "person@example.com", KeyboardType.Email, enabled = !state.busy,
            )
            if (isAgent) AccessFieldRow(agent, { agent = it }, stringResource(R.string.access_host_agent), "researcher-1", KeyboardType.Ascii, enabled = !state.busy)
        }
        GroupedSection(stringResource(R.string.access_connect_level_heading)) {
            // A new default already means no access until a level is chosen.
            if (isAgent || !isNew) PickRow(stringResource(R.string.access_host_no_access), pick == AccessLevelPick.Denied, enabled = !state.busy) { pick = AccessLevelPick.Denied }
            binding.offeredLevels(state.levels, original.levelId).forEach { level ->
                AccessLevelPickRow(level, pick.levelId == level.id, enabled = !state.busy) { pick = AccessLevelPick.Level(level.id) }
            }
        }
        if (existing != null) HostAgentRemoval(state, change, existing, title, actions)
    }
}

/** Takes an agent off the list. Its person's default would then apply to it, which the owner has to mean. */
@Composable
private fun HostAgentRemoval(state: AccessConnectionState, change: AccessHostChange.Agent, agent: AccessHostBinding.Agent, name: String, actions: AccessConnectionActions) {
    var asking by remember(change) { mutableStateOf(false) }
    val other = change.entry?.other
    GroupedSection(footer = stringResource(R.string.access_host_remove_help)) {
        ActionRow(stringResource(R.string.access_host_remove_ask), enabled = !state.busy, danger = true) { asking = true }
    }
    // The gateway may know of a default this phone had not read yet.
    if (!asking && state.fallback == null) return
    val dismiss = { asking = false; actions.dismissFallback() }
    val c = OmTheme.colors
    val takesDefault = other != null || state.fallback != null
    AlertDialog(
        onDismissRequest = dismiss,
        containerColor = c.bgSecondary,
        title = { Text(stringResource(R.string.access_host_remove_title, name), color = c.textPrimary) },
        text = {
            Text(
                when {
                    other != null -> stringResource(R.string.access_host_remove_then_level, agent.person, state.levelName(other.levelId))
                    takesDefault -> stringResource(R.string.access_host_remove_then_default, agent.person)
                    else -> stringResource(R.string.access_host_remove_then_none, agent.person)
                },
                color = c.textSecondary,
            )
        },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                TextButton({ dismiss(); actions.removeAgent(agent, acceptingDefault = takesDefault) }) {
                    Text(stringResource(if (takesDefault) R.string.access_host_remove_default else R.string.access_host_remove), color = if (takesDefault) c.accent else c.danger)
                }
                if (takesDefault && agent.levelId != null) TextButton({ dismiss(); actions.setAgent(agent.person, agent.agent, null) }) {
                    Text(stringResource(R.string.access_host_fallback_deny), color = c.danger)
                }
            }
        },
        dismissButton = { TextButton(dismiss) { Text(stringResource(R.string.access_action_cancel), color = c.textSecondary) } },
    )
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
    GatewaySettingsPage(stringResource(R.string.access_host_title), back, actions = {
        if (binding == null) BarAction(stringResource(if (state.busy) R.string.access_state_saving else R.string.access_host_bind), ready && !state.busy) { actions.bindHost(issuer, audience) }
        else SaveAction(ready, state.busy) { actions.bindHost(issuer, audience) }
    }) {
        PageHeader(connection.name, detail = stringResource(R.string.access_host_explanation))
        if (state.problem != null || changesHost) GroupedSection {
            state.problem?.let { NoteRow(it.text(), Tone.DANGER) }
            if (changesHost) NoteRow(stringResource(R.string.access_host_change_warning), Tone.WARNING)
        }
        GroupedSection(stringResource(R.string.access_host_issuer), stringResource(R.string.access_host_issuer_detail)) {
            AccessFieldRow(issuer, { issuer = it; actions.clearCheck() }, stringResource(R.string.access_host_issuer), "https://agents.example.com", KeyboardType.Uri, enabled = !state.busy)
            ActionRow(stringResource(R.string.access_host_check), enabled = !state.busy && issuer.isNotBlank()) { actions.checkHost(issuer) }
            state.check?.let { NoteRow(it.message.text(), if (it.ok) Tone.SUCCESS else Tone.DANGER, joined = true) }
        }
        GroupedSection(
            stringResource(R.string.access_host_audience),
            stringResource(R.string.access_host_audience_detail).takeIf { audiences.isNotEmpty() },
        ) {
            if (audiences.isEmpty()) NoteRow(stringResource(R.string.access_host_no_audience), Tone.WARNING)
            audiences.forEach { PickRow(it, it == audience, enabled = !state.busy) { audience = it } }
        }
        if (binding != null) GroupedSection {
            ActionRow(stringResource(R.string.access_host_unbind_ask), enabled = !state.busy, danger = true) { unbinding = true }
        }
    }
    if (unbinding) Confirm(
        stringResource(R.string.access_host_unbind_title, connection.name), stringResource(R.string.access_host_unbind_help),
        stringResource(R.string.access_host_unbind), dismiss = stringResource(R.string.access_host_keep), onDismiss = { unbinding = false }, onConfirm = actions::unbindHost,
    )
}
