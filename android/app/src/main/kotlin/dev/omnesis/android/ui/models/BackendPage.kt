// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.ProviderLogos
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.ValueRow
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.number

/** One model server. It shares its [BackendsViewModel] with the list it was opened from. */
@Composable
fun BackendDetailScreen(
    backendKey: String,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    vm: BackendsViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val verifies by vm.verifies.collectAsStateWithLifecycle()
    val probes by vm.probes.collectAsStateWithLifecycle()
    val notice by vm.notice.collectAsStateWithLifecycle()
    BackendPageFrame(stringResource(R.string.backends_backend), state, vm, onBack, onOpenSettings) { overview, leave ->
        val row = ModelManagement.httpBackends(overview).firstOrNull { it.key == backendKey }
        // Its removal, once it worked, is told by the list.
        LeaveOnceRemoved(gone = row == null, notice, onBack) { onRemoving ->
            BackendDetailContent(
                backendKey = backendKey,
                row = row,
                probe = probes[backendKey],
                verifies = verifies,
                busy = busy,
                failure = notice?.takeUnless { it.ok }?.text,
                onBack = leave,
                onTest = { vm.probe(backendKey) },
                onVerify = { vm.verify(it, force = false) },
                onReVerify = { vm.verify(it, force = true) },
                onRemove = {
                    onRemoving()
                    vm.remove(backendKey)
                },
                proof = { EnclaveProofCard(backendKey) },
            )
        }
    }
}

/**
 * What the pages opened from the list of backends have in common: they wait for, or say they could not read, what the
 * list reads, and what was said on one of them does not follow the owner back.
 */
@Composable
internal fun BackendPageFrame(
    title: String,
    state: Loadable<ModelsOverview>,
    vm: BackendsViewModel,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
    content: @Composable (ModelsOverview, leave: () -> Unit) -> Unit,
) {
    val logos by vm.logos.collectAsStateWithLifecycle()
    val leave = {
        vm.dismissNotice()
        onBack()
    }
    BackHandler(onBack = leave)
    when (state) {
        is Loadable.Content -> ProviderLogos(logos) { content(state.value, leave) }
        Loadable.Loading -> GatewaySettingsScaffold(title, leave) {
            LoadingView(it, style = LoadingStyle.Cards, label = stringResource(R.string.backends_loading))
        }
        is Loadable.Error -> GatewaySettingsScaffold(title, leave) {
            GatewayErrorView("load backends", state.throwable, vm::load, onOpenSettings, it)
        }
    }
}

/** Leaves the page once what it was about is [gone] because the owner removed it here. */
@Composable
internal fun LeaveOnceRemoved(
    gone: Boolean,
    notice: BackendsViewModel.Notice?,
    onLeave: () -> Unit,
    content: @Composable (onRemoving: () -> Unit) -> Unit,
) {
    var removing by remember { mutableStateOf(false) }
    LaunchedEffect(removing, gone, notice) {
        if (removing && gone) onLeave() else if (notice?.ok == false) removing = false
    }
    if (!(removing && gone)) content { removing = true }
}

@Composable
fun BackendDetailContent(
    backendKey: String,
    row: ModelManagement.BackendRow?,
    probe: BackendsViewModel.ProbeState? = null,
    verifies: Map<String, BackendsViewModel.VerifyState> = emptyMap(),
    busy: Boolean = false,
    /** Why it could not be removed. */
    failure: String? = null,
    onBack: () -> Unit = {},
    onTest: () -> Unit = {},
    onVerify: (ModelManagement.VerifyTarget) -> Unit = {},
    onReVerify: (ModelManagement.VerifyTarget) -> Unit = {},
    onRemove: () -> Unit = {},
    /** Shown for a confidential backend: what the gateway checked about its enclave. */
    proof: @Composable () -> Unit = {},
) {
    var confirming by remember { mutableStateOf(false) }
    GatewaySettingsPage(stringResource(R.string.backends_backend), onBack) {
        if (row == null) {
            PageHeader(backendKey, detail = stringResource(R.string.backends_gone))
            return@GatewaySettingsPage
        }
        val health = backendHealth(row)
        PageHeader(
            row.key,
            detail = row.status.reason?.takeIf { it.isNotBlank() && health != Health.CONNECTED },
            mark = shieldMark(row.status.isConfidential),
        ) {
            health?.let { StatusLine(it.label(), it.color()) }
        }
        if (!row.decisionOnly) {
            GroupedSection {
                ActionRow(
                    stringResource(R.string.backends_test),
                    enabled = !busy,
                    busy = probe == BackendsViewModel.ProbeState.Probing,
                    onClick = onTest,
                )
                ProbeResult(probe)
            }
        }
        BackendFacts(row)
        if (row.status.isConfidential) proof()
        CapabilityChecks(row, verifies, busy, onVerify, onReVerify)
        GroupedSection {
            ActionRow(stringResource(R.string.backends_remove), enabled = !busy, danger = true) { confirming = true }
            failure?.let { RowOutcome(it, failed = true) }
        }
    }
    if (confirming) {
        Confirm(
            title = stringResource(R.string.backends_remove_title),
            text = stringResource(R.string.backends_remove_text, backendKey),
            action = stringResource(R.string.models_remove),
            onDismiss = { confirming = false },
            onConfirm = onRemove,
        )
    }
}

@Composable
private fun ProbeResult(probe: BackendsViewModel.ProbeState?) {
    when (probe) {
        null, BackendsViewModel.ProbeState.Probing -> Unit
        is BackendsViewModel.ProbeState.Ok ->
            RowOutcome(stringResource(R.string.backends_test_ok, modelCount(probe.modelCount)), failed = false)
        is BackendsViewModel.ProbeState.Reachable ->
            JoinedNote(stringResource(R.string.backends_test_no_list, probe.reason), Tone.WARNING)
        is BackendsViewModel.ProbeState.Fail -> RowOutcome(probe.reason, failed = true)
    }
}

@Composable
private fun BackendFacts(row: ModelManagement.BackendRow) = GroupedSection {
    row.displayUrl?.let { GroupedRow(stringResource(R.string.gateway_settings_address), it) }
    GroupedRow(stringResource(R.string.backends_serves), ModelManagement.servesLabel(row.status))
    if (!row.decisionOnly) ValueRow(stringResource(R.string.models_title), number(row.status.models?.size ?: 0))
    ValueRow(
        stringResource(R.string.backends_api_key),
        stringResource(if (row.status.hasApiKey == true) R.string.backends_key_set else R.string.backends_key_not_set),
    )
}

/**
 * Asks a model to do what it is said to be able to do. A server only lists what its models claim; a check makes the
 * smallest call that the capability needs.
 */
@Composable
private fun CapabilityChecks(
    row: ModelManagement.BackendRow,
    verifies: Map<String, BackendsViewModel.VerifyState>,
    busy: Boolean,
    onVerify: (ModelManagement.VerifyTarget) -> Unit,
    onReVerify: (ModelManagement.VerifyTarget) -> Unit,
) = GroupedSection(header = stringResource(R.string.backends_checks)) {
    val targets = ModelManagement.verifyTargets(row)
    if (targets.isEmpty()) {
        NoteRow(stringResource(if (row.decisionOnly) R.string.backends_checks_decision else R.string.backends_checks_none))
    }
    targets.forEach { target ->
        val state = verifies[target.id]
        ActionRow(
            ModelManagement.roleLabel(target.role),
            caption = target.model,
            enabled = !busy,
            busy = state is BackendsViewModel.VerifyState.Verifying,
            modifier = Modifier.testTag("backend-check-${target.id}"),
            // The gateway remembers an answer; asking again is for a new one.
            onClick = { if (state is BackendsViewModel.VerifyState.Verdict) onReVerify(target) else onVerify(target) },
        )
        when (state) {
            null, BackendsViewModel.VerifyState.Verifying -> Unit
            is BackendsViewModel.VerifyState.Verdict -> RowOutcome(
                state.detail.ifBlank { stringResource(if (state.supported) R.string.backends_supported else R.string.backends_not_supported) },
                failed = !state.supported,
            )
            is BackendsViewModel.VerifyState.Error ->
                RowOutcome(stringResource(R.string.backends_check_failed, state.reason), failed = true)
        }
    }
}
