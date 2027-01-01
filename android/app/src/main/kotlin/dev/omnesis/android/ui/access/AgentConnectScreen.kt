// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.HourglassEmpty
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.DisclosureRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.devices.PairingCountdown
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone

/** An agent signs in while its owner is still at the other computer, so the guide keeps looking while it is open. */
private const val AGENT_ARRIVAL_INTERVAL_MILLIS = 4_000L

/**
 * The connect guide: where the agent runs, the address it gets there, and how each common agent is set up with
 * it. Everything here is copied or shared to the computer the agent runs on. A sign-in that starts meanwhile
 * shows at the top, ready to review. [onReview] opens a request, or the entry of a code when it has none;
 * [onConnectivity] opens the page where the gateway gets an address agents can use.
 */
@Composable
internal fun AgentConnectScreen(
    state: AgentConnectState,
    actions: AgentConnectActions,
    onClose: () -> Unit,
    onReview: (String?) -> Unit,
    onConnectivity: () -> Unit = {},
) {
    val context = LocalContext.current
    AccessAutoRefresh(active = true, AGENT_ARRIVAL_INTERVAL_MILLIS, actions::refresh)
    BackHandler { if (state.agentId != null) actions.openAgent(null) else onClose() }
    LaunchedEffect(state.certificate) {
        state.certificate?.let { context.shareFile(it.name, it.pem); actions.certificateShared() }
    }
    if (state.agentId != null) AgentSetupPage(state, actions, onReview, onConnectivity) else AgentGuidePage(state, actions, onClose, onReview, onConnectivity)
}

@Composable
private fun AgentGuidePage(
    state: AgentConnectState,
    actions: AgentConnectActions,
    onClose: () -> Unit,
    onReview: (String?) -> Unit,
    onConnectivity: () -> Unit,
) = GatewaySettingsPage(stringResource(R.string.access_home_connect_agent), onClose) {
    if (state.overview == null) {
        val error = state.loadError
        if (error == null) LoadingRows(style = LoadingStyle.Cards, label = stringResource(R.string.access_state_loading))
        else GroupedSection {
            NoteRow(accessManagementError(error as? Exception ?: Exception(error), reading = true), Tone.DANGER)
            ActionRow(stringResource(R.string.access_action_try_again), onClick = actions::refresh)
        }
        return@GatewaySettingsPage
    }
    AgentArrivalGroup(state.arrival, onReview)
    GroupedSection(stringResource(R.string.access_guide_where)) {
        AgentLocation.entries.forEach { location ->
            PickRow(stringResource(location.title), state.location == location, true, stringResource(location.detail)) { actions.choose(location) }
        }
    }
    AgentAddressGroup(state, actions, onConnectivity)
    if (state.setups.isNotEmpty()) GroupedSection(stringResource(R.string.access_guide_setup)) {
        state.setups.forEach { setup ->
            GroupedRow(
                setup.name,
                if (setup.block != null) stringResource(R.string.access_guide_cannot_use_short) else null,
                captionColor = OmTheme.colors.warning,
                leading = { AccessAgentLogo(setup.name, 24.dp) },
                opensPage = true,
            ) { actions.openAgent(setup.id) }
        }
    }
    GroupedSection(footer = stringResource(R.string.access_guide_code)) {
        ActionRow(stringResource(R.string.access_guide_enter_code)) { onReview(null) }
    }
}

/** What happened since the guide opened: an agent asking to connect, one that may but has yet to sign in, or one that has. */
@Composable
private fun AgentArrivalGroup(arrival: AgentArrival, onReview: (String?) -> Unit) {
    val request = arrival.request
    val allowed = arrival.allowed
    val connection = arrival.connection
    val (icon, text) = when {
        request != null -> Icons.Outlined.Key to stringResource(R.string.access_guide_arrival_request, request.clientName)
        allowed != null -> Icons.Outlined.HourglassEmpty to stringResource(R.string.access_guide_arrival_allowed, allowed)
        connection != null -> Icons.Outlined.CheckCircle to stringResource(R.string.access_guide_arrival_connected, connection)
        else -> return
    }
    val waiting = request == null && allowed != null
    GroupedSection {
        GroupedRow(
            text,
            if (waiting) stringResource(R.string.access_guide_arrival_finish) else null,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            leading = { Icon(icon, contentDescription = null, tint = if (waiting) OmTheme.colors.textSecondary else OmTheme.colors.success, modifier = Modifier.size(22.dp)) },
        )
        if (request != null) ActionRow(stringResource(R.string.access_guide_review_request)) { onReview(request.id) }
    }
}

/** The address the agent gets at the chosen location, or why there is none yet. */
@Composable
private fun AgentAddressGroup(state: AgentConnectState, actions: AgentConnectActions, onConnectivity: () -> Unit) {
    val guide = state.guide
    val home = state.location == AgentLocation.HOME
    val missing = when {
        guide == null -> R.string.access_guide_no_address
        guide.predatesLocations && state.addresses.isEmpty() -> R.string.access_guide_old_gateway
        home && !guide.homeOffered -> R.string.access_guide_home_not_offered
        home && !guide.homeAllowed -> null
        state.addresses.isNotEmpty() -> null
        home -> R.string.access_guide_home_none
        state.location == AgentLocation.AWAY -> R.string.access_guide_no_away
        else -> R.string.access_guide_machine_none
    }
    val footer = if (missing == null && guide != null && state.location == AgentLocation.MACHINE) {
        val standing = (guide.machineProblem ?: accessWords(R.string.access_guide_machine_only)).text()
        if (guide.machineNeedsTrust) standing + " " + stringResource(R.string.access_guide_machine_needs_trust) else standing
    } else null
    GroupedSection(stringResource(R.string.access_guide_address), footer) {
        when {
            missing != null -> {
                NoteRow(stringResource(missing), Tone.WARNING)
                if (missing == R.string.access_guide_no_address || missing == R.string.access_guide_no_away) ConnectivityRow(onConnectivity)
            }
            home && guide?.homeAllowed == false -> AllowHomeNetwork(state, actions)
            else -> {
                if (state.addresses.size > 1) state.addresses.forEach { address ->
                    PickRow(stringResource(address.label), address == state.address, true, address.resource) { actions.pick(address) }
                }
                state.address?.let { AgentCopyRow(it.resource) }
            }
        }
    }
}

@Composable
private fun ConnectivityRow(open: () -> Unit) = LinkRow(stringResource(R.string.gateway_settings_connectivity), onClick = open)

@Composable
private fun AllowHomeNetwork(state: AgentConnectState, actions: AgentConnectActions) {
    val c = OmTheme.colors
    GroupedContent {
        Text(stringResource(R.string.access_guide_home_closed), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
        listOf(R.string.access_guide_home_reach, R.string.access_guide_home_trust, R.string.access_guide_home_hosted).forEach {
            Text(stringResource(it), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
        }
    }
    ActionRow(
        stringResource(if (state.allowingHome) R.string.access_guide_home_allowing else R.string.access_guide_home_allow),
        enabled = !state.allowingHome, busy = state.allowingHome,
    ) { actions.allowHomeNetwork() }
    state.homeProblem?.let { NoteRow(it.text(), Tone.DANGER, joined = true) }
}

/**
 * How one agent is set up with the chosen address: what to run or paste on its computer, in order, or why it
 * cannot use the address.
 */
@Composable
private fun AgentSetupPage(state: AgentConnectState, actions: AgentConnectActions, onReview: (String?) -> Unit, onConnectivity: () -> Unit) {
    val setup = state.setup
    GatewaySettingsPage(stringResource(R.string.access_guide_setup), { actions.openAgent(null) }) {
        if (setup == null) {
            GroupedSection { NoteRow(stringResource(R.string.access_guide_address_gone), Tone.WARNING) }
            return@GatewaySettingsPage
        }
        AgentArrivalGroup(state.arrival, onReview)
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            AccessAgentLogo(setup.name, 32.dp)
            PageHeader(setup.name, Modifier.weight(1f), detail = setup.reach?.text())
        }
        val block = setup.block
        if (block != null) BlockedGroup(block, setup.name, onConnectivity)
        else {
            setup.tailscale?.let { GroupedSection { NoteRow(it.text()) } }
            setup.trust?.let { TrustGroup(it, setup.name, state, actions) }
            if (setup.pairs) AgentPairingGroups(setup.name, state, actions)
            CommandsGroup(setup, state.address?.resource)
            setup.headless?.let { headless ->
                GroupedSection {
                    DisclosureRow(stringResource(R.string.access_guide_headless)) {
                        NoteRow(headless.note.text())
                        headless.command?.let { AgentCopyRow(it, stringResource(R.string.access_guide_headless_command)) }
                    }
                }
            }
        }
        GroupedSection { DocsRow(stringResource(R.string.access_guide_docs, setup.name), setup.docsAnchor) }
    }
}

@Composable
private fun BlockedGroup(block: AgentBlock, name: String, onConnectivity: () -> Unit) {
    val lines = block.lines(name)
    GroupedSection {
        NoteRow(lines.first().text(), Tone.WARNING)
        NoteRow(lines.drop(1).map { it.text() }.joinToString("\n\n"), joined = true)
        if (lines.last() == accessWords(R.string.access_guide_publish) || (block as? AgentBlock.HomeCertificate)?.machinePlain == false) ConnectivityRow(onConnectivity)
        if ((block as? AgentBlock.Unnamed)?.remedy == AgentBlock.UnnamedRemedy.CERTIFICATE) DocsLinkRow(stringResource(R.string.access_guide_unnamed_fix), CERTIFICATE_DOCS)
    }
}

@Composable
private fun DocsRow(label: String, anchor: String) = DocsLinkRow(label, connectDocs(anchor))

@Composable
private fun DocsLinkRow(label: String, url: String) {
    val uris = LocalUriHandler.current
    ActionRow(label, icon = Icons.AutoMirrored.Outlined.OpenInNew) { runCatching { uris.openUri(url) } }
}

/** What to run or paste, in order; or one of several ways, picked first. */
@Composable
private fun CommandsGroup(setup: AgentSetup, address: String?) {
    var picked by remember(setup.id) { mutableIntStateOf(0) }
    GroupedSection(stringResource(R.string.access_setup_connect, setup.name), setup.note?.text()) {
        when {
            setup.commands.isEmpty() -> address?.let { AgentCopyRow(it, stringResource(R.string.access_guide_address)) }
            setup.alternatives && setup.commands.size > 1 -> {
                setup.commands.forEachIndexed { index, command -> PickRow(command.title.text(), picked == index, true) { picked = index } }
                AgentCopyRow(setup.commands[picked.coerceAtMost(setup.commands.lastIndex)].value)
            }
            else -> setup.commands.forEach { AgentCopyRow(it.value, it.title.text()) }
        }
    }
}

@Composable
private fun TrustGroup(trust: AgentTrustStep, name: String, state: AgentConnectState, actions: AgentConnectActions) {
    val where = stringResource(R.string.access_guide_trust_variable, trust.variable, name)
    val footer = if (trust.authority) where + "\n\n" + stringResource(R.string.access_guide_trust_authority) else where
    GroupedSection(stringResource(R.string.access_guide_trust_first), footer) {
        trust.savedAs?.let { file ->
            ActionRow(stringResource(R.string.access_guide_trust_share), icon = Icons.Outlined.Share) { actions.shareCertificate(file) }
            state.certificateProblem?.let { NoteRow(it.text(), Tone.DANGER, joined = true) }
            NoteRow(stringResource(R.string.access_guide_trust_save, file, name))
        }
        AgentCopyRow(trust.command)
        DocsRow(stringResource(R.string.access_guide_trust_docs), "trust-certificate")
    }
}

/** Pairs a managed integration's machine: the address it connects to, what the code is for, and the code. */
@Composable
private fun AgentPairingGroups(name: String, state: AgentConnectState, actions: AgentConnectActions) {
    val pairing = state.pairing
    val enabled = !pairing.busy
    if (state.harnessAddresses.size > 1) GroupedSection(stringResource(R.string.access_guide_harness_address)) {
        state.harnessAddresses.forEach { address ->
            PickRow(
                address.gatewayUrl, address == state.harness, enabled,
                stringResource(if (address.direct) R.string.access_guide_harness_direct else R.string.access_guide_harness_proxy),
            ) { actions.changePairing { it.copy(gatewayUrl = address.gatewayUrl) } }
        }
    }
    if (pairing.devices.isNotEmpty()) GroupedSection(stringResource(R.string.access_guide_reconnect_question, name)) {
        pairing.devices.forEach { device ->
            val target = AgentPairingState.Target.Device(device.id)
            val status = when {
                device.revoked -> R.string.access_guide_device_revoked
                device.online == true -> R.string.access_guide_device_online
                else -> R.string.access_guide_device_offline
            }
            PickRow(
                stringResource(R.string.access_guide_reconnect, device.name), pairing.target == target, enabled,
                stringResource(status) + "\n" + stringResource(R.string.access_guide_reconnect_detail),
            ) { actions.changePairing { it.choose(target) } }
        }
        PickRow(
            stringResource(R.string.access_guide_another), pairing.target == AgentPairingState.Target.Another, enabled,
            stringResource(R.string.access_guide_another_detail),
        ) { actions.changePairing { it.choose(AgentPairingState.Target.Another) } }
    }
    PairingCodeGroup(pairing, actions::createPairingCode)
}

@Composable
private fun PairingCodeGroup(pairing: AgentPairingState, create: () -> Unit) {
    val pending = pairing.pending
    val device = pairing.device
    val footer = when {
        pending != null -> R.string.access_setup_code_below
        !pairing.loaded -> R.string.access_guide_code_checking
        pairing.chosen -> R.string.access_guide_code_hint
        else -> R.string.access_guide_code_choose_first
    }
    GroupedSection(stringResource(R.string.pair_code), stringResource(footer)) {
        if (pending != null) GroupedContent {
            SelectionContainer {
                Text(pending.pairingCode, style = MaterialTheme.typography.titleLarge.copy(fontFamily = FontFamily.Monospace), color = OmTheme.colors.textPrimary)
            }
            PairingCountdown(pending)
        } else ActionRow(
            when {
                pairing.busy -> stringResource(R.string.access_guide_code_creating)
                device != null -> stringResource(R.string.access_guide_code_create_for, device.name)
                else -> stringResource(R.string.access_guide_code_create)
            },
            enabled = !pairing.busy && pairing.chosen, busy = pairing.busy, onClick = create,
        )
        pairing.problem?.let { NoteRow(it.text(), Tone.DANGER, joined = true) }
    }
}
