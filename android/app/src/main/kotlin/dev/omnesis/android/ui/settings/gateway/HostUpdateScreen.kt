// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.HostUpdateSnapshot
import dev.omnesis.android.transport.settings.HostUpdateTracker
import dev.omnesis.android.transport.settings.HostUpdateTracker.Phase
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.ValueRow
import javax.inject.Inject
import kotlinx.coroutines.launch

@HiltViewModel
class HostUpdateViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    private val tracker = HostUpdateTracker()
    val state = tracker.state

    /** Only a gateway that takes the owner's decisions from the app lets a phone start its update. */
    val allowed = session.ownerActionsAvailable

    suspend fun load() = with { tracker.load(it) }

    suspend fun follow() = with { tracker.run(it) }

    /** The rest of the app learns the new version, and what the new gateway can do. */
    suspend fun refreshStatus() {
        session.refreshStatus()
    }

    fun retry() {
        viewModelScope.launch { load() }
    }

    fun review() {
        viewModelScope.launch { with { tracker.review(it) } }
    }

    fun start(plan: HostUpdateSnapshot.Plan) {
        viewModelScope.launch { with { tracker.start(plan, it) } }
    }

    fun dismiss() = tracker.dismiss()

    /** Read each time: the session's client is rebuilt while the gateway restarts. */
    private suspend fun with(action: suspend (GatewaySettingsClient) -> Unit) {
        session.session?.gatewaySettings?.let { action(it) }
    }
}

@Composable
internal fun HostUpdateScreen(navigation: GatewaySettingsNavigation, vm: HostUpdateViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val allowed by vm.allowed.collectAsStateWithLifecycle()
    // An update under way keeps its screen even while the gateway cannot say what it supports.
    val shown = allowed || state.phase != Phase.Idle
    ReadWhileShown(shown to state.following) {
        if (state.following) vm.follow() else if (shown && !state.loaded) vm.load()
    }
    LaunchedEffect(state.phase is Phase.Updated) {
        if (state.phase is Phase.Updated) vm.refreshStatus()
    }
    HostUpdateContent(state, shown, navigation, vm::retry, vm::review, vm::start, vm::dismiss)
}

/** Updates the computer that runs the gateway, and says it is updated only once the new version answers. */
@Composable
internal fun HostUpdateContent(
    state: HostUpdateTracker.State,
    allowed: Boolean,
    navigation: GatewaySettingsNavigation,
    onRetry: () -> Unit = {},
    onReview: () -> Unit = {},
    onStart: (HostUpdateSnapshot.Plan) -> Unit = {},
    onDismiss: () -> Unit = {},
) {
    val title = stringResource(R.string.gateway_settings_gateway_update)
    if (allowed && !state.loaded && state.phase == Phase.Idle) {
        return GatewaySettingsUnread(title, "check for an update", state.loadError, navigation.onBack, onRetry, navigation.onOpenSettings)
    }
    GatewaySettingsPage(title, navigation.onBack) {
        if (allowed) {
            state.loadError?.takeUnless { state.following }?.let { StaleNotice(it, onRetry) }
            state.failure?.let { FailureNotice(it) }
            GroupedSection { Status(state, onRetry, onReview) }
        } else {
            GroupedSection {
                NoteRow(stringResource(R.string.gateway_settings_this_gateway_cant_be_updated_from_the))
                CopyRow(UPDATE_COMMAND)
            }
        }
        GroupedSection(footer = stringResource(R.string.gateway_settings_your_other_computers_are_updated_from)) {
            LinkRow(stringResource(R.string.gateway_settings_devices), onClick = navigation.onOpenDevices)
        }
    }
    state.confirming?.let { plan ->
        Confirm(
            stringResource(R.string.gateway_settings_update_the_gateway),
            stringResource(R.string.gateway_settings_omnesis_is_replaced_by_the_gateway, plan.currentVersion, plan.targetVersion),
            stringResource(R.string.gateway_settings_update_to, plan.targetVersion),
            danger = false,
            onDismiss = onDismiss,
            onConfirm = { onStart(plan) },
        )
    }
}

private const val UPDATE_COMMAND = "omnesis update"

@Composable
private fun Status(state: HostUpdateTracker.State, onRetry: () -> Unit, onReview: () -> Unit) {
    state.version?.let { ValueRow(stringResource(R.string.gateway_settings_installed), it) }
    when (val phase = state.phase) {
        Phase.Idle -> Plan(state.plan, onReview)
        is Phase.Starting -> WaitingRow(stringResource(R.string.gateway_settings_starting), stringResource(R.string.gateway_settings_target, phase.target))
        is Phase.Updating -> WaitingRow(
            if (phase.reconnecting) stringResource(R.string.gateway_settings_the_gateway_is_restarting_reconnecting) else stringResource(R.string.gateway_settings_updating_the_gateway),
            stringResource(R.string.gateway_settings_target, phase.target),
        )
        is Phase.Updated -> NoteRow(stringResource(R.string.gateway_settings_updated_the_gateway_now_runs, phase.version), Tone.SUCCESS)
        is Phase.NotRunning -> NoteRow(
            stringResource(R.string.gateway_settings_the_updater_finished_but_the_gateway, phase.running ?: "–", phase.target),
            Tone.DANGER,
        )
        is Phase.Failed -> {
            NoteRow(listOfNotNull(stringResource(R.string.gateway_settings_the_update_to_failed, phase.target), phase.detail).joinToString(" "), Tone.DANGER)
            Plan(state.plan, onReview)
        }
        is Phase.Unreachable -> {
            NoteRow(stringResource(R.string.gateway_settings_the_gateway_has_not_come_back_check_it), Tone.DANGER)
            ActionRow(stringResource(R.string.gateway_settings_check_again), onClick = onRetry)
        }
    }
}

@Composable
private fun Plan(plan: HostUpdateSnapshot.Plan?, onReview: () -> Unit) {
    if (plan == null) return NoteRow(stringResource(R.string.gateway_settings_the_gateway_is_up_to_date), Tone.SUCCESS)
    ValueRow(stringResource(R.string.gateway_settings_available), plan.targetVersion)
    if (plan.supported == false) {
        NoteRow(plan.unsupportedReason ?: stringResource(R.string.gateway_settings_this_gateway_cannot_start_its_own))
        CopyRow(UPDATE_COMMAND)
    } else {
        ActionRow(stringResource(R.string.gateway_settings_update_the_gateway_2), onClick = onReview)
    }
}
