// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.session.StepUpBrowser
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.AddressCheck
import dev.omnesis.android.transport.dto.HostTailscale
import dev.omnesis.android.transport.dto.HostTailscaleResult
import dev.omnesis.android.transport.dto.RemoteAccess
import dev.omnesis.android.transport.dto.TailscaleDevice
import dev.omnesis.android.transport.dto.TailscaleDeviceChange
import dev.omnesis.android.transport.settings.Connectivity
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.NewDeviceAnswer
import dev.omnesis.android.transport.settings.PhoneRoute
import dev.omnesis.android.transport.settings.TailscaleDevicePhase
import dev.omnesis.android.transport.settings.phase
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** What the gateway answered to the last thing asked of it, beside its settings. */
internal data class ConnectivityAnswers(
    /** Why Tailscale could not open an MCP address, by the address and the reach asked for. */
    val mcpRefusal: McpRefusal? = null,
    val hostRefusal: HostTailscaleResult? = null,
    val check: AddressCheck? = null,
    val checking: Boolean = false,
    val checkError: Throwable? = null,
) {
    data class McpRefusal(val address: String, val reach: String, val refusal: RemoteAccess.Refusal)
}

@HiltViewModel
class ConnectivityViewModel @Inject constructor(session: SessionManager, private val browser: StepUpBrowser) :
    GatewaySettingsViewModel<Connectivity>(session) {
    private val mutableAnswers = MutableStateFlow(ConnectivityAnswers())
    internal val answers = mutableAnswers.asStateFlow()

    /** Where this phone reaches the gateway now. */
    val route: PhoneRoute get() = PhoneRoute(session.session?.pairing?.url)

    override suspend fun read(client: GatewaySettingsClient) = Connectivity.read(client, state.value.value?.host)

    fun pause(overview: Boolean): Long = when {
        state.value.value?.inTransition == true -> 2_000
        overview -> 15_000
        else -> 10_000
    }

    fun first(way: String) = change("first") { client, known -> known.copy(remote = client.setFirstWay(way)) }

    fun newDevices(answer: NewDeviceAnswer) = change("devices") { client, known ->
        client.setNewDevicePolicy(answer.wire, browser::confirm)
        Connectivity.read(client, known.host)
    }

    fun mcp(address: String, reach: String) {
        mutableAnswers.value = mutableAnswers.value.copy(mcpRefusal = null)
        change("mcp") { client, known ->
            val remote = client.setMcpReach(address, reach, browser::confirm)
            remote.mcpRefusal?.let {
                mutableAnswers.value = mutableAnswers.value.copy(mcpRefusal = ConnectivityAnswers.McpRefusal(address, reach, it))
            }
            known.copy(remote = remote)
        }
    }

    fun check(address: String) {
        val client = session.session?.gatewaySettings ?: return
        if (mutableAnswers.value.checking) return
        mutableAnswers.value = mutableAnswers.value.copy(check = null, checkError = null, checking = true)
        viewModelScope.launch {
            val next = try {
                mutableAnswers.value.copy(check = client.checkAddress(address))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                mutableAnswers.value.copy(checkError = error)
            }
            mutableAnswers.value = next.copy(checking = false)
        }
    }

    /** What was checked no longer is what is typed. */
    fun forgetCheck() {
        mutableAnswers.value = mutableAnswers.value.copy(check = null, checkError = null)
    }

    fun ownAddress(url: String?) = change("address") { client, known ->
        client.setOwnAddress(url)
        if (url == null) forgetCheck()
        Connectivity.read(client, known.host)
    }

    fun lookAtHost() = change("check") { client, _ ->
        Connectivity.read(client).also {
            if (it.host?.servesGateway == true) mutableAnswers.value = mutableAnswers.value.copy(hostRefusal = null)
        }
    }

    fun publishHost(open: Boolean) = host("publish") { client, _ -> client.publishHostTailscale(open, browser::confirm) }

    fun stopHost() = host("stop") { client, known -> Connectivity.stopHost(client, known) }

    fun device(change: TailscaleDeviceChange) = change("tailscale") { client, known ->
        known.copy(tailscale = client.changeTailscaleDevice(change, browser::confirm))
    }

    /** Runs a change, then reads what Tailscale does now; a refusal shows the command to run instead. */
    private fun host(name: String, action: suspend (GatewaySettingsClient, Connectivity) -> HostTailscaleResult) {
        mutableAnswers.value = mutableAnswers.value.copy(hostRefusal = null)
        change(name) { client, known ->
            val result = action(client, known)
            mutableAnswers.value = mutableAnswers.value.copy(hostRefusal = result.takeUnless { it.ok })
            Connectivity.read(client)
        }
    }

    private fun change(name: String, action: suspend (GatewaySettingsClient, Connectivity) -> Connectivity) {
        val known = state.value.value ?: return
        perform(name) { action(it, known) }
    }
}

/** What the connectivity screens can ask for. */
internal data class ConnectivityActions(
    val retry: () -> Unit = {},
    val first: (String) -> Unit = {},
    val newDevices: (NewDeviceAnswer) -> Unit = {},
    val mcp: (String, String) -> Unit = { _, _ -> },
    val check: (String) -> Unit = {},
    val forgetCheck: () -> Unit = {},
    val ownAddress: (String?) -> Unit = {},
    val lookAtHost: () -> Unit = {},
    val publishHost: (Boolean) -> Unit = {},
    val stopHost: () -> Unit = {},
    val device: (TailscaleDeviceChange) -> Unit = {},
)

internal enum class ConnectivityPage { MCP, OWN_ADDRESS, HOST_TAILSCALE, TAILSCALE_DEVICE }

@Composable
internal fun ConnectivityScreen(navigation: GatewaySettingsNavigation, vm: ConnectivityViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val answers by vm.answers.collectAsStateWithLifecycle()
    var page by rememberSaveable { mutableStateOf<ConnectivityPage?>(null) }
    ReadWhileShown(page, pause = { vm.pause(page == null) }) { vm.load() }
    BackHandler(page != null) { page = null }
    val actions = remember(vm) {
        ConnectivityActions(
            vm::retry, vm::first, vm::newDevices, vm::mcp, vm::check, vm::forgetCheck, vm::ownAddress,
            vm::lookAtHost, vm::publishHost, vm::stopHost, vm::device,
        )
    }
    val within = navigation.copy(onBack = { page = null })
    when (page) {
        null -> ConnectivityContent(state, navigation, actions) { page = it }
        ConnectivityPage.MCP -> McpAddressesContent(state, answers, within, actions)
        ConnectivityPage.OWN_ADDRESS -> OwnAddressContent(state, answers, vm.route, within, actions)
        ConnectivityPage.HOST_TAILSCALE -> HostTailscaleContent(state, answers, vm.route, within, actions)
        ConnectivityPage.TAILSCALE_DEVICE -> TailscaleDeviceContent(state, vm.route, within, actions)
    }
}

/** A page over the gateway's ways in. */
@Composable
internal fun ConnectivityFrame(
    title: String,
    state: GatewaySettingsResource.State<Connectivity>,
    navigation: GatewaySettingsNavigation,
    actions: ConnectivityActions,
    content: @Composable ColumnScope.(Connectivity) -> Unit,
) = GatewaySettingsPage(
    title, "load the remote access settings", state, navigation.onBack, actions.retry, navigation.onOpenSettings, content = content,
)

/** How devices and agents reach the gateway, at home and away. */
@Composable
internal fun ConnectivityContent(
    state: GatewaySettingsResource.State<Connectivity>,
    navigation: GatewaySettingsNavigation,
    actions: ConnectivityActions = ConnectivityActions(),
    onOpen: (ConnectivityPage) -> Unit = {},
) = ConnectivityFrame(stringResource(R.string.gateway_settings_connectivity), state, navigation, actions) { value ->
    val free = state.busy == null
    val host = value.host?.takeUnless { it.state == "unsupported" }
    GroupedSection(stringResource(R.string.gateway_settings_away_from_home), stringResource(R.string.gateway_settings_at_home_your_devices_always_connect)) {
        WayRow(stringResource(R.string.gateway_settings_omnesis_relay), relaySummary(value), value.relayOn, navigation.onOpenAccount)
        value.tailscale?.let {
            WayRow(stringResource(R.string.gateway_settings_this_gateways_own_tailscale_device), it.summary(), it.enabled) { onOpen(ConnectivityPage.TAILSCALE_DEVICE) }
        }
        if (host?.servesGateway == true) HostRow(host, onOpen)
        WayRow(stringResource(R.string.gateway_settings_your_own_domain_or_reverse_proxy), value.ownAddress ?: stringResource(R.string.gateway_settings_none), value.ownAddress != null) {
            onOpen(ConnectivityPage.OWN_ADDRESS)
        }
    }
    if (value.tailscale?.enabled == true && value.relayOn) {
        val relay = stringResource(R.string.gateway_settings_omnesis_relay)
        GroupedSection(
            footer = if (value.remote.first == "relay") {
                stringResource(R.string.gateway_settings_a_device_that_pairs_gets_the_relay)
            } else {
                stringResource(R.string.gateway_settings_a_device_that_pairs_gets_the_tailscale)
            },
        ) {
            ChoiceRow(
                stringResource(R.string.gateway_settings_network_priority),
                listOf("tailscale", "relay"),
                value.remote.first.orEmpty(),
                free,
                name = {
                    when (it) {
                        "tailscale" -> "Tailscale"
                        "relay" -> relay
                        else -> "–"
                    }
                },
                onSelect = actions.first,
            )
        }
    }
    val on = (listOfNotNull(value.homeMcp) + value.awayMcp).filter { it.reach != "off" }
    GroupedSection(stringResource(R.string.gateway_settings_assistants), stringResource(R.string.gateway_settings_agents_like_claude_code_codex_or)) {
        val names = on.map { it.title() }
        WayRow(stringResource(R.string.gateway_settings_mcp_server), if (on.isEmpty()) stringResource(R.string.gateway_settings_the_gateways_computer_only) else names.joinToString(", "), on.isNotEmpty()) {
            onOpen(ConnectivityPage.MCP)
        }
    }
    NewDevices(value, free, actions.newDevices)
    if (host != null && host.servesGateway != true) {
        GroupedSection(stringResource(R.string.gateway_settings_advanced)) { HostRow(host, onOpen) }
    }
}

@Composable
private fun HostRow(host: HostTailscale, onOpen: (ConnectivityPage) -> Unit) =
    WayRow(stringResource(R.string.gateway_settings_tailscale_on_the_gateways_computer), host.summary(), host.servesGateway == true) {
        onOpen(ConnectivityPage.HOST_TAILSCALE)
    }

/** One way in: the dot says whether it is in use. */
@Composable
private fun WayRow(title: String, detail: String, on: Boolean, onClick: () -> Unit) {
    val c = OmTheme.colors
    GroupedRow(
        title,
        detail,
        leading = {
            Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(8.dp).background(if (on) c.success else c.textMuted, CircleShape))
            }
        },
        opensPage = true,
        onClick = onClick,
    )
}

@Composable
private fun relaySummary(value: Connectivity): String = when {
    value.relay == null -> stringResource(R.string.gateway_settings_couldnt_check)
    !value.relayEstablished -> stringResource(R.string.gateway_settings_needs_an_omnesis_account)
    value.relayOn -> value.relay?.hostname ?: stringResource(R.string.gateway_settings_on)
    else -> stringResource(R.string.gateway_settings_off)
}

/** What happens when a new device asks to join, over every way it can ask. */
@Composable
private fun NewDevices(value: Connectivity, free: Boolean, onChoose: (NewDeviceAnswer) -> Unit) {
    val answer = value.policy.answer ?: return
    val held = value.relay?.incidentHold != null
    GroupedSection(
        stringResource(R.string.gateway_settings_when_a_new_device_asks_to_join),
        when (answer) {
            NewDeviceAnswer.ASK -> stringResource(R.string.gateway_settings_you_approve_each_one_in_devices)
            NewDeviceAnswer.AUTOMATIC -> stringResource(R.string.gateway_settings_a_device_signed_in_as_you_joins_at_once)
            NewDeviceAnswer.CODE -> stringResource(R.string.gateway_settings_new_devices_need_a_code_from_devices)
            NewDeviceAnswer.SPLIT -> stringResource(R.string.gateway_settings_devices_signing_in_with_your_account)
        },
    ) {
        ChoiceRow(
            stringResource(R.string.gateway_settings_new_devices),
            value.policy.choices + listOfNotNull(NewDeviceAnswer.SPLIT.takeIf { answer == it }),
            answer,
            free && !held,
            name = {
                when (it) {
                    NewDeviceAnswer.ASK -> stringResource(R.string.gateway_settings_ask_me_first)
                    NewDeviceAnswer.AUTOMATIC -> stringResource(R.string.gateway_settings_my_devices_join_automatically)
                    NewDeviceAnswer.CODE -> stringResource(R.string.gateway_settings_pairing_code_only)
                    NewDeviceAnswer.SPLIT -> stringResource(R.string.gateway_settings_different_for_each_way)
                }
            },
            onSelect = onChoose,
        )
        if (held) NoteRow(stringResource(R.string.gateway_settings_every_new_device_waits_for_your), Tone.DANGER)
    }
}

@Composable
internal fun RemoteAccess.McpAddress.title(): String = when (id) {
    "home" -> stringResource(R.string.gateway_settings_your_home_network)
    "relay" -> stringResource(R.string.gateway_settings_omnesis_relay)
    "tailnet" -> stringResource(R.string.gateway_settings_this_gateways_own_tailscale_device)
    "host" -> stringResource(R.string.gateway_settings_tailscale_on_the_gateways_computer)
    "domain" -> stringResource(R.string.gateway_settings_your_own_domain_or_reverse_proxy)
    else -> id
}

@Composable
internal fun HostTailscale.summary(): String = when (state) {
    "available" -> if (servesGateway == true) url.orEmpty() else stringResource(R.string.gateway_settings_not_serving_this_gateway)
    "missing" -> stringResource(R.string.gateway_settings_not_installed_on_this_computer)
    "stopped" -> stringResource(R.string.gateway_settings_installed_but_not_running_or_not_signed)
    else -> stringResource(R.string.gateway_settings_couldnt_check)
}

@Composable
private fun TailscaleDevice.summary(): String = when (phase) {
    TailscaleDevicePhase.OFF -> stringResource(R.string.gateway_settings_off)
    TailscaleDevicePhase.STARTING, TailscaleDevicePhase.RESTARTING -> stringResource(R.string.gateway_settings_starting)
    TailscaleDevicePhase.NEEDS_SIGN_IN -> stringResource(R.string.gateway_settings_waiting_for_you_to_sign_in_to_tailscale)
    TailscaleDevicePhase.NEEDS_APPROVAL -> stringResource(R.string.gateway_settings_waiting_for_approval_in_your_tailscale)
    TailscaleDevicePhase.CONNECTED -> node?.dnsName ?: deviceName ?: stringResource(R.string.gateway_settings_connected)
    TailscaleDevicePhase.UNAVAILABLE, TailscaleDevicePhase.STOPPED -> stringResource(R.string.gateway_settings_needs_attention_on_its_page)
}

/** Why this phone may lose the gateway, said before the change that would do it. */
@Composable
internal fun phoneRouteWarning(): String =
    stringResource(R.string.gateway_settings_this_phone_reaches_the_gateway_at_that)
