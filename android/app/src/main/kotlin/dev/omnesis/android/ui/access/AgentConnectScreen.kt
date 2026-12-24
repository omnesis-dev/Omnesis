// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.ui.common.TimeFormat

/** An agent signs in while its owner is still at the other computer, so the guide keeps looking while it is open. */
private const val AGENT_ARRIVAL_INTERVAL_MILLIS = 4_000L

/**
 * The connect guide: where the agent runs, the address it gets there, and how each common agent is set up with
 * it. Everything here is copied or shared to the computer the agent runs on. A sign-in that starts meanwhile
 * shows at the top, ready to review. [onReview] opens a request, or the entry of a code when it has none.
 */
@Composable
internal fun AgentConnectScreen(state: AgentConnectState, actions: AgentConnectActions, onClose: () -> Unit, onReview: (String?) -> Unit) {
    val context = LocalContext.current
    AccessAutoRefresh(active = true, AGENT_ARRIVAL_INTERVAL_MILLIS, actions::refresh)
    BackHandler { if (state.agentId != null) actions.openAgent(null) else onClose() }
    LaunchedEffect(state.certificate) {
        state.certificate?.let { context.shareFile(it.name, it.pem); actions.certificateShared() }
    }
    if (state.agentId != null) AgentSetupPage(state, actions, onReview) else AgentGuidePage(state, actions, onClose, onReview)
}

@Composable
private fun AgentGuidePage(state: AgentConnectState, actions: AgentConnectActions, onClose: () -> Unit, onReview: (String?) -> Unit) {
    AccessPage(stringResource(R.string.access_home_connect_agent), stringResource(R.string.access_action_close), onClose) {
        val error = state.loadError
        if (state.overview == null) {
            if (error == null) LoadingRows(style = LoadingStyle.Cards, label = stringResource(R.string.access_state_loading))
            else {
                AccessNotice(accessManagementError(error as? Exception ?: Exception(error), reading = true), error = true)
                AccessTextAction(stringResource(R.string.access_action_try_again), onClick = actions::refresh)
            }
            return@AccessPage
        }
        AgentArrivalCard(state.arrival, onReview)
        Section(R.string.access_guide_where, first = true)
        AccessOptions {
            AgentLocation.entries.forEach { location ->
                AccessChoice(stringResource(location.title), stringResource(location.detail), state.location == location) { actions.choose(location) }
            }
        }
        Section(R.string.access_guide_address)
        AgentAddressSection(state, actions)
        if (state.setups.isNotEmpty()) {
            Section(R.string.access_guide_agents)
            state.setups.forEachIndexed { index, setup -> AgentRow(setup, last = index == state.setups.lastIndex) { actions.openAgent(setup.id) } }
        }
        Section(R.string.access_guide_code)
        AccessSecondaryButton(stringResource(R.string.access_guide_enter_code)) { onReview(null) }
    }
}

@Composable
private fun Section(title: Int, first: Boolean = false) {
    if (!first) AccessGap(AccessUi.SectionGap)
    AccessSectionHeading(stringResource(title))
    AccessGap(AccessUi.HeadingGap)
}

@Composable
private fun AgentRow(setup: AgentSetup, last: Boolean, open: () -> Unit) {
    val colors = AccessUi.colors
    AccessRow(Modifier.clickable(role = Role.Button, onClick = open), last = last, dividerInset = 36.dp) {
        AccessAgentLogo(setup.name, 24.dp)
        Column(Modifier.weight(1f)) {
            Text(setup.name, style = AccessType.RowTitle, color = colors.primary)
            if (setup.block != null) Text(stringResource(R.string.access_guide_cannot_use_short), style = AccessType.RowSecondary, color = colors.danger)
        }
        AccessChevron()
    }
}

/** What happened since the guide opened: an agent asking to connect, or one that now is. */
@Composable
private fun AgentArrivalCard(arrival: AgentArrival, onReview: (String?) -> Unit) {
    val request = arrival.request
    if (request != null) ArrivalCard(Icons.Outlined.Key, stringResource(R.string.access_guide_arrival_request, request.clientName)) {
        AccessPrimaryButton(stringResource(R.string.access_guide_review_request), enabled = true) { onReview(request.id) }
    } else arrival.connection?.let { ArrivalCard(Icons.Outlined.CheckCircle, stringResource(R.string.access_guide_arrival_connected, it)) }
}

@Composable
private fun ArrivalCard(icon: ImageVector, text: String, action: (@Composable () -> Unit)? = null) {
    val colors = AccessUi.colors
    Column(
        Modifier.fillMaxWidth().background(colors.surface, RoundedCornerShape(14.dp)).padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(icon, contentDescription = null, tint = colors.success, modifier = Modifier.size(22.dp))
            Text(text, style = AccessType.CardTitle, color = colors.primary)
        }
        action?.invoke()
    }
    AccessGap(24.dp)
}

/** The address the agent gets at the chosen location, or why there is none yet. */
@Composable
private fun AgentAddressSection(state: AgentConnectState, actions: AgentConnectActions) {
    val guide = state.guide
    val none = when {
        guide == null -> R.string.access_guide_no_oauth
        guide.predatesLocations && state.addresses.isEmpty() -> R.string.access_guide_old_gateway
        state.location == AgentLocation.HOME && !guide.homeOffered -> R.string.access_guide_home_not_offered
        state.location == AgentLocation.HOME && !guide.homeAllowed -> null
        state.addresses.isNotEmpty() -> null
        state.location == AgentLocation.HOME -> R.string.access_guide_home_none
        state.location == AgentLocation.AWAY -> R.string.access_guide_away_none
        else -> R.string.access_guide_machine_none
    }
    if (none != null || guide == null) {
        AccessNotice(stringResource(none ?: R.string.access_guide_no_oauth))
        return
    }
    if (state.location == AgentLocation.HOME && !guide.homeAllowed) {
        AllowHomeNetwork(state, actions)
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (state.addresses.size > 1) AccessOptions {
            state.addresses.forEach { address ->
                AccessChoice(stringResource(address.label), address.resource, address == state.address) { actions.pick(address) }
            }
        }
        state.address?.let { AccessCopyBox(it.resource) }
        if (state.location == AgentLocation.MACHINE) AccessDetailText((guide.machineProblem ?: accessWords(R.string.access_guide_machine_only)).text())
    }
}

@Composable
private fun AllowHomeNetwork(state: AgentConnectState, actions: AgentConnectActions) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.access_guide_home_closed), style = AccessType.CardTitle, color = AccessUi.colors.primary)
        listOf(R.string.access_guide_home_reach, R.string.access_guide_home_trust, R.string.access_guide_home_hosted).forEach {
            AccessDetailText("• " + stringResource(it))
        }
        AccessSecondaryButton(stringResource(if (state.allowingHome) R.string.access_guide_home_allowing else R.string.access_guide_home_allow), enabled = !state.allowingHome) { actions.allowHomeNetwork() }
        state.homeProblem?.let { AccessProblem(it.text()) }
    }
}

/**
 * How one agent is set up with the chosen address: what to run or paste on its computer, in order, or why it
 * cannot use the address.
 */
@Composable
private fun AgentSetupPage(state: AgentConnectState, actions: AgentConnectActions, onReview: (String?) -> Unit) {
    val setup = state.setup
    AccessPage(setup?.name.orEmpty(), stringResource(R.string.access_action_back), { actions.openAgent(null) }) {
        if (setup == null) {
            AccessNotice(stringResource(R.string.access_guide_address_gone))
            return@AccessPage
        }
        AgentArrivalCard(state.arrival, onReview)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            AccessAgentLogo(setup.name, 32.dp)
            Text(setup.name, style = AccessType.Question, color = AccessUi.colors.primary)
        }
        AccessGap(24.dp)
        val block = setup.block
        Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
            if (block != null) AccessNotice(block.lines(setup.name).map { it.text() }.joinToString("\n\n"), error = true)
            else {
                setup.reach?.let { AccessDetailText(it.text()) }
                setup.trust?.let { TrustStep(it, setup.name, state, actions) }
                if (setup.pairs) AgentPairingSection(setup.name, state, actions)
                if (setup.commands.isEmpty()) state.address?.let { AccessCopyBox(it.resource, stringResource(R.string.access_guide_address)) }
                Commands(setup)
                setup.note?.let { AccessDetailText(it.text()) }
                setup.headless?.let { headless ->
                    Step(stringResource(R.string.access_guide_headless)) {
                        AccessDetailText(headless.note.text())
                        headless.command?.let { AccessCopyBox(it, stringResource(R.string.access_guide_headless_command)) }
                    }
                }
            }
            DocsLink(stringResource(R.string.access_guide_docs, setup.name), setup.docsAnchor)
        }
    }
}

@Composable
private fun Step(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(title, style = AccessType.CardTitle, color = AccessUi.colors.primary)
        content()
    }
}

@Composable
private fun DocsLink(label: String, anchor: String) {
    val uris = LocalUriHandler.current
    AccessTextAction(label, wrapping = true) { runCatching { uris.openUri(connectDocs(anchor)) } }
}

@Composable
private fun Commands(setup: AgentSetup) {
    if (!setup.alternatives || setup.commands.size < 2) {
        setup.commands.forEach { AccessCopyBox(it.value, it.title.text()) }
        return
    }
    var picked by remember(setup.id) { mutableIntStateOf(0) }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        AccessOptions { setup.commands.forEachIndexed { index, command -> AccessChoice(command.title.text(), null, picked == index) { picked = index } } }
        AccessCopyBox(setup.commands[picked.coerceAtMost(setup.commands.lastIndex)].value)
    }
}

@Composable
private fun TrustStep(trust: AgentTrustStep, name: String, state: AgentConnectState, actions: AgentConnectActions) {
    Step(stringResource(R.string.access_guide_trust_first)) {
        trust.savedAs?.let { file ->
            AccessDetailText(stringResource(R.string.access_guide_trust_save, file, name))
            AccessSecondaryButton(stringResource(R.string.access_guide_trust_share)) { actions.shareCertificate(file) }
            state.certificateProblem?.let { AccessProblem(it.text()) }
            if (trust.authority) AccessDetailText(stringResource(R.string.access_guide_trust_authority))
        }
        AccessCopyBox(trust.command)
        AccessDetailText(stringResource(R.string.access_guide_trust_variable, trust.variable, name))
        DocsLink(stringResource(R.string.access_guide_trust_docs), "trust-certificate")
    }
}

/** Pairs a managed integration's machine: the address it connects to, what the code is for, and the code. */
@Composable
private fun AgentPairingSection(name: String, state: AgentConnectState, actions: AgentConnectActions) {
    val pairing = state.pairing
    val enabled = !pairing.busy
    if (state.harnessAddresses.size > 1) Step(stringResource(R.string.access_guide_harness_address)) {
        AccessOptions {
            state.harnessAddresses.forEach { address ->
                AccessChoice(
                    address.gatewayUrl,
                    stringResource(if (address.direct) R.string.access_guide_harness_direct else R.string.access_guide_harness_proxy),
                    address == state.harness, enabled,
                ) { actions.changePairing { it.copy(gatewayUrl = address.gatewayUrl) } }
            }
        }
    }
    if (pairing.devices.isNotEmpty()) Step(stringResource(R.string.access_guide_reconnect_question, name)) {
        AccessOptions {
            pairing.devices.forEach { device ->
                val target = AgentPairingState.Target.Device(device.id)
                val status = when {
                    device.revoked -> R.string.access_guide_device_revoked
                    device.online == true -> R.string.access_guide_device_online
                    else -> R.string.access_guide_device_offline
                }
                AccessChoice(
                    stringResource(R.string.access_guide_reconnect, device.name),
                    stringResource(status) + "\n" + stringResource(R.string.access_guide_reconnect_detail),
                    pairing.target == target, enabled,
                ) { actions.changePairing { it.choose(target) } }
            }
            AccessChoice(
                stringResource(R.string.access_guide_another), stringResource(R.string.access_guide_another_detail),
                pairing.target == AgentPairingState.Target.Another, enabled,
            ) { actions.changePairing { it.choose(AgentPairingState.Target.Another) } }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        val pending = pairing.pending
        val device = pairing.device
        if (pending != null) {
            Text(stringResource(R.string.access_guide_code_ready, pending.pairingCode, TimeFormat.clock(pending.expiresAt)), style = AccessType.RowSecondary, color = AccessUi.colors.primary)
        } else {
            val label = when {
                pairing.busy -> stringResource(R.string.access_guide_code_creating)
                device != null -> stringResource(R.string.access_guide_code_create_for, device.name)
                else -> stringResource(R.string.access_guide_code_create)
            }
            AccessSecondaryButton(label, enabled = enabled && pairing.chosen) { actions.createPairingCode() }
            AccessDetailText(stringResource(when {
                !pairing.loaded -> R.string.access_guide_code_checking
                pairing.chosen -> R.string.access_guide_code_hint
                else -> R.string.access_guide_code_choose_first
            }))
        }
        pairing.problem?.let { AccessProblem(it.text()) }
    }
}
