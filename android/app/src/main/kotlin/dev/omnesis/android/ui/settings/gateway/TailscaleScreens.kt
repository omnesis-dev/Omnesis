// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.transport.dto.HostTailscale
import dev.omnesis.android.transport.dto.TailscaleDevice
import dev.omnesis.android.transport.dto.TailscaleDeviceChange
import dev.omnesis.android.transport.settings.Connectivity
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.PhoneRoute
import dev.omnesis.android.transport.settings.TAILSCALE_NAME_LIMIT
import dev.omnesis.android.transport.settings.TailscaleDevicePhase
import dev.omnesis.android.transport.settings.phase
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.common.ValueRow

/** The Tailscale app already on the gateway's computer, serving the gateway. */
@Composable
internal fun HostTailscaleContent(
    state: GatewaySettingsResource.State<Connectivity>,
    answers: ConnectivityAnswers,
    route: PhoneRoute,
    navigation: GatewaySettingsNavigation,
    actions: ConnectivityActions = ConnectivityActions(),
) {
    val known = state.value?.host
    val onInternet = known?.publicGateway == true
    // The switch follows what Tailscale does, until the owner moves it.
    var wanted by remember(onInternet, known?.servesGateway) { mutableStateOf(onInternet) }
    var stopping by remember { mutableStateOf(false) }
    var leavingInternet by remember { mutableStateOf(false) }
    val free = state.busy == null
    ConnectivityFrame(stringResource(R.string.gateway_settings_tailscale_on_the_gateways_computer), state, navigation, actions) { value ->
        val host = value.host
        when {
            host == null -> GroupedSection { NoteRow(stringResource(R.string.gateway_settings_couldnt_check)) }
            host.state != "available" -> GroupedSection {
                NoteRow(host.reason ?: host.summary())
                if (host.state == "missing") WebLink(stringResource(R.string.gateway_settings_install_tailscale), "https://tailscale.com/download")
            }
            else -> GroupedSection(
                footer = stringResource(R.string.gateway_settings_for_the_portal_and_devices_without),
            ) {
                HostState(host)
                if (host.blocked == null) {
                    ToggleRow(stringResource(R.string.gateway_settings_also_reachable_from_the_internet), wanted, enabled = free) { wanted = it }
                    if (host.servesGateway != true || wanted != onInternet) {
                        val leaves = onInternet && !wanted
                        ActionRow(if (leaves) stringResource(R.string.gateway_settings_take_it_off_the_internet) else stringResource(R.string.gateway_settings_set_it_up_for_me), enabled = free) {
                            if (leaves) leavingInternet = true else actions.publishHost(wanted)
                        }
                    }
                }
                if (host.servesGateway == true) {
                    ActionRow(stringResource(R.string.gateway_settings_stop_serving_this_gateway), enabled = free, danger = true) { stopping = true }
                }
                answers.hostRefusal?.let { HostCommand(it.reason, it.command) }
            }
        }
        GroupedSection {
            ActionRow(if (state.busy == "check") stringResource(R.string.gateway_settings_checking) else stringResource(R.string.gateway_settings_check_again), enabled = free, onClick = actions.lookAtHost)
        }
    }
    val warning = if (route.uses(known?.url)) " " + phoneRouteWarning() else ""
    if (stopping) {
        Confirm(
            stringResource(R.string.gateway_settings_stop_serving_this_gateway_2),
            stringResource(R.string.gateway_settings_your_devices_and_agents_that_use_lose, known?.url.orEmpty()) + warning,
            stringResource(R.string.gateway_settings_stop_serving),
            onDismiss = { stopping = false },
            onConfirm = actions.stopHost,
        )
    }
    if (leavingInternet) {
        Confirm(
            stringResource(R.string.gateway_settings_take_it_off_the_internet_2),
            stringResource(R.string.gateway_settings_the_portal_and_devices_without) + warning,
            stringResource(R.string.gateway_settings_take_it_off_the_internet),
            onDismiss = { leavingInternet = false },
            onConfirm = { actions.publishHost(false) },
        )
    }
}

@Composable
private fun HostState(host: HostTailscale) {
    val url = host.url
    val blocked = host.blocked
    when {
        host.servesGateway == true && url != null -> {
            NoteRow(
                when {
                    host.publicGateway == true -> stringResource(R.string.gateway_settings_serving_this_gateway_on_your_tailscale)
                    host.publicMcp == true -> stringResource(R.string.gateway_settings_serving_this_gateway_on_your_tailscale_2)
                    else -> stringResource(R.string.gateway_settings_serving_this_gateway_to_your_tailscale)
                },
                Tone.SUCCESS,
            )
            CopyRow(url)
        }
        blocked != null -> NoteRow(blocked, Tone.WARNING)
        else -> NoteRow(stringResource(R.string.gateway_settings_omnesis_runs_the_tailscale_command_for))
    }
    host.port?.takeIf { it != 443 }?.let {
        NoteRow(stringResource(R.string.gateway_settings_another_app_uses_the_usual_address_so, it.toString()))
    }
}

private enum class DeviceLoss { TURN_OFF, SIGN_OUT, RENAME }

/** The gateway as a device of its own on the owner's Tailscale network. */
@Composable
internal fun TailscaleDeviceContent(
    state: GatewaySettingsResource.State<Connectivity>,
    route: PhoneRoute,
    navigation: GatewaySettingsNavigation,
    actions: ConnectivityActions = ConnectivityActions(),
) {
    val known = state.value?.tailscale
    var name by remember(known?.deviceName) { mutableStateOf(known?.deviceName.orEmpty()) }
    var confirming by remember { mutableStateOf<DeviceLoss?>(null) }
    val free = state.busy == null
    ConnectivityFrame("Tailscale", state, navigation, actions) { value ->
        val device = value.tailscale ?: return@ConnectivityFrame
        DeviceStatus(device, free, actions)
        if (!device.enabled) return@ConnectivityFrame
        if (device.phase == TailscaleDevicePhase.CONNECTED) {
            GroupedSection(stringResource(R.string.gateway_settings_address)) {
                device.url?.let { CopyRow(it) }
                (device.owner?.login ?: device.owner?.displayName)?.let { ValueRow(stringResource(R.string.gateway_settings_tailscale_account), it) }
                Certificate(device.certificate)
            }
        }
        PublicAddress(device.publicMcp)
        Rename(device, name, { name = it }, free = free) { confirming = DeviceLoss.RENAME }
        GroupedSection {
            if (device.phase == TailscaleDevicePhase.CONNECTED) {
                ActionRow(stringResource(R.string.gateway_settings_sign_out_of_tailscale), enabled = free, danger = true) { confirming = DeviceLoss.SIGN_OUT }
            }
            ActionRow(stringResource(R.string.gateway_settings_turn_off), enabled = free, danger = true) { confirming = DeviceLoss.TURN_OFF }
        }
    }
    val warning = if (route.uses(known?.node?.dnsName) || route.uses(known?.url)) " " + phoneRouteWarning() else ""
    val dismiss = { confirming = null }
    when (confirming) {
        null -> Unit
        DeviceLoss.TURN_OFF -> Confirm(
            stringResource(R.string.gateway_settings_turn_off_tailscale),
            stringResource(R.string.gateway_settings_devices_that_use_this_gateways) + warning,
            stringResource(R.string.gateway_settings_turn_off),
            onDismiss = dismiss,
        ) { actions.device(TailscaleDeviceChange.Enable(false)) }
        DeviceLoss.SIGN_OUT -> Confirm(
            stringResource(R.string.gateway_settings_sign_out_of_tailscale_2),
            stringResource(R.string.gateway_settings_this_gateway_leaves_your_tailscale) + warning,
            stringResource(R.string.gateway_settings_sign_out),
            onDismiss = dismiss,
        ) { actions.device(TailscaleDeviceChange.SignOut) }
        DeviceLoss.RENAME -> Confirm(
            stringResource(R.string.gateway_settings_change_the_name),
            stringResource(R.string.gateway_settings_the_name_is_part_of_the_gateways) + warning,
            stringResource(R.string.gateway_settings_change_the_name_2),
            danger = false,
            onDismiss = dismiss,
        ) { actions.device(TailscaleDeviceChange.Name(name.trim())) }
    }
}

@Composable
private fun DeviceStatus(device: TailscaleDevice, free: Boolean, actions: ConnectivityActions) = GroupedSection(
    footer = stringResource(R.string.gateway_settings_reach_this_gateway_from_your_own),
) {
    when (device.phase) {
        TailscaleDevicePhase.OFF -> {
            NoteRow(stringResource(R.string.gateway_settings_turn_it_on_to_give_this_gateway_its_own))
            ActionRow(if (free) stringResource(R.string.gateway_settings_turn_on) else stringResource(R.string.gateway_settings_turning_on), enabled = free) { actions.device(TailscaleDeviceChange.Enable(true)) }
        }
        TailscaleDevicePhase.STARTING -> WaitingRow(stringResource(R.string.gateway_settings_connecting_this_gateway_to_tailscale))
        TailscaleDevicePhase.RESTARTING -> WaitingRow(stringResource(R.string.gateway_settings_tailscale_stopped_unexpectedly_on_this))
        TailscaleDevicePhase.NEEDS_SIGN_IN -> {
            NoteRow(stringResource(R.string.gateway_settings_sign_in_to_tailscale_to_add_this))
            val link = device.signInUrl?.takeIf { it.startsWith("https://") }
            if (link == null) {
                WaitingRow(stringResource(R.string.gateway_settings_getting_a_sign_in_link))
            } else {
                WebLink(stringResource(R.string.gateway_settings_open_sign_in_page), link)
                ActionRow(stringResource(R.string.gateway_settings_get_a_new_link), enabled = free) { actions.device(TailscaleDeviceChange.SignIn) }
            }
        }
        TailscaleDevicePhase.NEEDS_APPROVAL -> {
            NoteRow(stringResource(R.string.gateway_settings_your_tailscale_network_requires_an, device.deviceName.orEmpty()))
            AdminConsole()
        }
        TailscaleDevicePhase.CONNECTED ->
            NoteRow(stringResource(R.string.gateway_settings_connected_as, device.node?.dnsName ?: device.deviceName.orEmpty()), Tone.SUCCESS)
        TailscaleDevicePhase.STOPPED -> {
            NoteRow(stringResource(R.string.gateway_settings_this_gateway_is_no_longer_connected_to), Tone.WARNING)
            ActionRow(stringResource(R.string.gateway_settings_sign_in_again), enabled = free) { actions.device(TailscaleDeviceChange.SignIn) }
        }
        TailscaleDevicePhase.UNAVAILABLE -> NoteRow(device.helper?.reason ?: stringResource(R.string.gateway_settings_tailscale_cant_start_on_this_gateway), Tone.DANGER)
    }
}

@Composable
private fun AdminConsole() = WebLink(stringResource(R.string.gateway_settings_open_the_admin_console), "https://login.tailscale.com/admin/machines")

@Composable
private fun Certificate(certificate: TailscaleDevice.Certificate?) {
    val reason = certificate?.reason
    when {
        certificate?.source == "tailscale" -> NoteRow(stringResource(R.string.gateway_settings_trusted_certificate_browsers_and_apps), Tone.SUCCESS)
        reason == "pending" -> WaitingRow(stringResource(R.string.gateway_settings_getting_a_trusted_certificate))
        reason == "https-disabled" || reason == "magicdns-disabled" -> {
            NoteRow(
                if (reason == "https-disabled") {
                    stringResource(R.string.gateway_settings_https_certificates_are_turned_off_in)
                } else {
                    stringResource(R.string.gateway_settings_device_names_magicdns_are_turned_off_in)
                },
                Tone.WARNING,
            )
            WebLink(stringResource(R.string.gateway_settings_turn_on_https_certificates), "https://login.tailscale.com/admin/dns")
        }
        certificate?.error != null ->
            NoteRow(stringResource(R.string.gateway_settings_couldnt_get_a_trusted_certificate_from), Tone.WARNING)
    }
}

@Composable
private fun PublicAddress(open: TailscaleDevice.PublicMcp?) {
    if (open?.wanted != true) return
    GroupedSection(stringResource(R.string.gateway_settings_address_for_chatgpt_and_claude), stringResource(R.string.gateway_settings_choose_where_your_mcp_server_answers_on)) {
        when (open.state) {
            "on" -> open.url?.let { CopyRow(it) }
            "needs-enable" -> {
                NoteRow(stringResource(R.string.gateway_settings_allow_public_access_for_this_gateway_in))
                open.enableUrl?.let { WebLink(stringResource(R.string.gateway_settings_allow_in_tailscale), it) }
            }
            "starting" -> WaitingRow(stringResource(R.string.gateway_settings_opening))
            else -> NoteRow(open.reason ?: stringResource(R.string.gateway_settings_tailscale_cant_open_a_public_address))
        }
    }
}

@Composable
private fun Rename(device: TailscaleDevice, name: String, onChange: (String) -> Unit, free: Boolean, onSave: () -> Unit) = GroupedSection(
    stringResource(R.string.gateway_settings_device_name),
    stringResource(R.string.gateway_settings_your_devices_see_the_gateway_under_this),
) {
    val typed = name.trim()
    val long = typed.length > TAILSCALE_NAME_LIMIT
    GroupedContent {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            GroupedTextField(
                stringResource(R.string.gateway_settings_device_name), name, onChange, Modifier.weight(1f),
                showsLabel = false, keyboardType = KeyboardType.Ascii,
                problem = if (long) stringResource(R.string.gateway_settings_use_63_characters_or_fewer) else null,
            )
            TextButton(onClick = onSave, enabled = free && typed.isNotEmpty() && typed != device.deviceName && !long) { Text(stringResource(R.string.settings_save)) }
        }
        if (long) Note(stringResource(R.string.gateway_settings_use_63_characters_or_fewer), Tone.DANGER)
    }
    when (device.node?.naming) {
        "pending" -> WaitingRow(stringResource(R.string.gateway_settings_renaming_to, device.deviceName.orEmpty()))
        "taken" -> {
            NoteRow(
                stringResource(R.string.gateway_settings_tailscale_named_it_because_is_already, device.node?.name.orEmpty(), device.deviceName.orEmpty()),
                Tone.WARNING,
            )
            AdminConsole()
        }
        "renamed" -> {
            NoteRow(stringResource(R.string.gateway_settings_it_was_renamed_in_the_tailscale_admin))
            AdminConsole()
        }
    }
}
