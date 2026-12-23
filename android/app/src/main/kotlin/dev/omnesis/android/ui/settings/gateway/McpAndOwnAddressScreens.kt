// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.AddressCheck
import dev.omnesis.android.transport.dto.RemoteAccess
import dev.omnesis.android.transport.settings.Connectivity
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.transport.settings.PhoneRoute

/** Where agents may reach the gateway's MCP server. */
@Composable
internal fun McpAddressesContent(
    state: GatewaySettingsResource.State<Connectivity>,
    answers: ConnectivityAnswers,
    navigation: GatewaySettingsNavigation,
    actions: ConnectivityActions = ConnectivityActions(),
) = ConnectivityFrame(stringResource(R.string.gateway_settings_mcp_server), state, navigation, actions) { value ->
    val free = state.busy == null
    Note(stringResource(R.string.gateway_settings_agents_on_the_gateways_own_computer_can))
    HomeMcp(value.homeMcp, free, actions)
    if (value.awayMcp.isEmpty()) Section { Note(stringResource(R.string.gateway_settings_no_address_away_from_home_is_set_up_yet)) }
    value.awayMcp.forEach { row ->
        Section(row.title()) {
            Reach(row, free, actions)
            Endpoints(row)
            if (row.reach == "public" && (row.id == "host" || row.id == "tailnet")) {
                Note(stringResource(R.string.gateway_settings_only_the_mcp_server_goes_on_the))
            }
            if (row.opening == true) {
                Note(stringResource(R.string.gateway_settings_tailscale_hasnt_opened_it_yet_see_what))
            }
            if (row.reach != "off" && row.namesPort) {
                Note(stringResource(R.string.gateway_settings_some_agents_such_as_chatgpt_connect))
            }
            answers.mcpRefusal?.takeIf { it.address == row.id && it.reach != row.reach }?.let {
                HostCommand(it.refusal.reason, it.refusal.command)
            }
        }
    }
}

@Composable
private fun HomeMcp(row: RemoteAccess.McpAddress?, free: Boolean, actions: ConnectivityActions) {
    if (row == null) {
        return Section { Note(stringResource(R.string.gateway_settings_this_gateway_listens_on_its_own)) }
    }
    Section(row.title()) {
        Reach(row, free && (row.available == true || row.reach != "off"), actions)
        if (row.available != true) {
            Note(stringResource(R.string.gateway_settings_this_gateway_found_no_address_of_its))
        } else if (row.reach == "off") {
            Note(stringResource(R.string.gateway_settings_before_you_allow_it))
            Note("• " + stringResource(R.string.gateway_settings_any_device_on_your_network_can_reach))
            Note("• " + stringResource(R.string.gateway_settings_the_agents_computer_has_to_trust_this))
            Note("• " + stringResource(R.string.gateway_settings_hosted_apps_such_as_chatgpt_cant_use_it))
            WebLink(stringResource(R.string.gateway_settings_home_network_in_the_docs), "https://omnesis.dev/docs/connect#home-network")
        }
        Endpoints(row)
    }
}

@Composable
private fun Reach(row: RemoteAccess.McpAddress, enabled: Boolean, actions: ConnectivityActions) = ChoiceRow(
    stringResource(R.string.gateway_settings_agents),
    row.choices ?: listOf(row.reach),
    row.reach,
    enabled,
    name = { reach ->
        when (reach) {
            "off" -> stringResource(R.string.gateway_settings_off)
            "private" -> stringResource(R.string.gateway_settings_your_tailscale_network)
            // The relay is reachable from the Internet anyway, so it is simply on.
            "public" -> if (row.id == "relay") stringResource(R.string.gateway_settings_on) else stringResource(R.string.gateway_settings_your_tailscale_network_and_the_internet)
            "on" -> if (row.id == "home") stringResource(R.string.gateway_settings_agents_may_sign_in) else stringResource(R.string.gateway_settings_on)
            else -> reach
        }
    },
    onSelect = { actions.mcp(row.id, it) },
)

@Composable
private fun Endpoints(row: RemoteAccess.McpAddress) {
    if (row.reach != "off") row.endpoints.forEach { CopyRow(it) }
}

/** The owner's own https address in front of the gateway, checked before it is used. */
@Composable
internal fun OwnAddressContent(
    state: GatewaySettingsResource.State<Connectivity>,
    answers: ConnectivityAnswers,
    route: PhoneRoute,
    navigation: GatewaySettingsNavigation,
    actions: ConnectivityActions = ConnectivityActions(),
) {
    var removing by remember { mutableStateOf(false) }
    val own = state.value?.ownAddress
    var address by remember(own) { mutableStateOf(answers.check?.url ?: own.orEmpty()) }
    // The gateway answers with the address written its own way.
    LaunchedEffect(answers.check) { answers.check?.let { address = it.url } }
    ConnectivityFrame(stringResource(R.string.gateway_settings_your_own_domain), state, navigation, actions) { value ->
        val free = state.busy == null
        val public = value.remote.publicBaseUrl
        if (public?.setByEnvironment == true) {
            Section {
                Note(stringResource(R.string.gateway_settings_this_gateways_public_address_is_set_by, public.configured.orEmpty()))
            }
            return@ConnectivityFrame
        }
        Section(
            stringResource(R.string.gateway_settings_the_address_you_publish_this_gateway_at),
            stringResource(R.string.gateway_settings_an_https_address_you_run_in_front_of),
        ) {
            Field(
                address,
                {
                    address = it
                    actions.forgetCheck()
                },
                placeholder = "https://omnesis.example.org",
                keyboard = KeyboardType.Uri,
            )
            ActionButton(
                if (answers.checking) stringResource(R.string.gateway_settings_checking) else stringResource(R.string.gateway_settings_check_it),
                free && !answers.checking && address.isNotBlank(),
            ) { actions.check(address.trim()) }
        }
        answers.checkError?.let { FailureNotice(it) }
        answers.check?.let { CheckResult(it, own, free, actions) }
        if (own != null) {
            Section { ActionButton(stringResource(R.string.gateway_settings_stop_using_this_address), free, danger = true) { removing = true } }
        }
    }
    if (removing && own != null) {
        Confirm(
            stringResource(R.string.gateway_settings_stop_using_this_address_2),
            if (route.uses(own)) phoneRouteWarning() else stringResource(R.string.gateway_settings_new_devices_and_agents_are_no_longer, own),
            stringResource(R.string.gateway_settings_stop_using_it),
            onDismiss = { removing = false },
            onConfirm = { actions.ownAddress(null) },
        )
    }
}

@Composable
private fun CheckResult(check: AddressCheck, own: String?, free: Boolean, actions: ConnectivityActions) = Section(stringResource(R.string.gateway_settings_checks)) {
    check.steps.orEmpty().forEach { step ->
        val name = when (step.id) {
            "resolves" -> stringResource(R.string.gateway_settings_name)
            "certificate" -> stringResource(R.string.gateway_settings_certificate)
            "answers" -> stringResource(R.string.gateway_settings_this_gateway)
            else -> step.id
        }
        Note(listOfNotNull(name, step.detail).joinToString(": "), if (step.ok) Tone.SUCCESS else Tone.DANGER)
    }
    Note(stringResource(R.string.gateway_settings_this_check_runs_inside_your_network_so))
    if (check.ok) {
        if (own == check.url) Note(stringResource(R.string.gateway_settings_this_gateway_uses_this_address), Tone.SUCCESS)
        else ActionButton(stringResource(R.string.gateway_settings_use_this_address), free) { actions.ownAddress(check.url) }
    }
}
