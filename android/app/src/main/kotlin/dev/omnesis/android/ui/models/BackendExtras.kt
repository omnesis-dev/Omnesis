// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.GppMaybe
import androidx.compose.material.icons.outlined.HourglassEmpty
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.BackendBrandIcon
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.BackendAttestation
import dev.omnesis.android.transport.dto.ClaudeCodeBackendStatus
import dev.omnesis.android.transport.dto.CodexRuntimeUpdate
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.ui.common.gatewayErrorKind
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.ReadWhileShown
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow
import dev.omnesis.android.ui.settings.gateway.gatewayTime
import dev.omnesis.android.ui.settings.gateway.number
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import javax.inject.Inject

@Composable
private fun ExtraCard(content: @Composable ColumnScope.() -> Unit) = OmnesisCard(Modifier.fillMaxWidth(), padding = OmSpacing.md) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm), content = content)
}

@Composable
private fun CardTitle(text: String) =
    Text(text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = OmTheme.colors.textPrimary)

@Composable
private fun CardButton(label: String, enabled: Boolean, onClick: () -> Unit) = OutlinedButton(onClick, enabled = enabled) {
    Text(label, color = if (enabled) OmTheme.colors.accent else OmTheme.colors.textMuted)
}

@HiltViewModel
class CodexRuntimeViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    private val resource = GatewaySettingsResource<CodexRuntimeUpdate>()
    val state = resource.state

    suspend fun load() {
        val client = session.session?.gatewaySettings ?: return
        resource.load { client.codexRuntimeUpdate() }
    }

    fun start() = change { it.startCodexRuntimeUpdate() }
    fun cancel() = change { it.cancelCodexRuntimeUpdate() }

    private fun change(action: suspend (GatewaySettingsClient) -> CodexRuntimeUpdate) {
        val client = session.session?.gatewaySettings ?: return
        viewModelScope.launch { resource.perform("codex") { action(client) } }
    }
}

/**
 * The Codex program on the gateway: its version, and updating it. Shows nothing on a gateway
 * that cannot update it.
 */
@Composable
internal fun CodexRuntimeCard(onChanged: () -> Unit, vm: CodexRuntimeViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val working = state.value?.working == true
    ReadWhileShown(working, pause = { if (vm.state.value.value?.working == true) 2_000 else null }) { vm.load() }
    // The models a new runtime offers appear once it is in use.
    var wasWorking by remember { mutableStateOf(false) }
    LaunchedEffect(working) {
        if (wasWorking && !working) onChanged()
        wasWorking = working
    }
    CodexRuntimeContent(state, onStart = vm::start, onCancel = vm::cancel)
}

@Composable
internal fun CodexRuntimeContent(
    state: GatewaySettingsResource.State<CodexRuntimeUpdate>,
    onStart: () -> Unit = {},
    onCancel: () -> Unit = {},
) {
    val value = state.value ?: return
    val plan = value.plan
    val operation = value.operation
    if (plan == null && operation == null) return
    val idle = state.busy == null
    ExtraCard {
        CardTitle(stringResource(R.string.gateway_settings_codex_runtime))
        plan?.currentVersion?.let { Note(stringResource(R.string.gateway_settings_installed_2, it)) }
        operation?.let {
            val text = codexState(it)
            when {
                !it.finished -> WaitingRow(text)
                it.state == "failed" || it.state == "rolled-back" -> Note(text, Tone.DANGER)
                else -> Note(text)
            }
            if (it.finished) it.reason?.let { reason -> Note(reason) }
            val models = it.newModels.orEmpty()
            if (it.state == "complete" && models.isNotEmpty()) Note(stringResource(R.string.gateway_settings_new_models_available, models.joinToString(", ")))
            if (it.cancellable) CardButton(stringResource(R.string.settings_cancel), idle, onCancel)
        }
        if (!value.working) {
            when (plan?.action) {
                "external" -> Note(stringResource(R.string.gateway_settings_runtime_managed_externally_update_it))
                "update", "repair" -> {
                    CardButton(if (plan.action == "repair") stringResource(R.string.gateway_settings_repair_runtime) else stringResource(R.string.gateway_settings_update_runtime), idle && plan.canUpdate != false, onStart)
                    if (plan.canUpdate == false) plan.reason?.let { Note(it) }
                }
            }
        }
        state.failure?.let { Note(gatewayErrorKind(it).detail("make that change"), Tone.DANGER) }
    }
}

@Composable
private fun codexState(operation: CodexRuntimeUpdate.Operation): String = when (operation.state) {
    "complete" -> stringResource(R.string.gateway_settings_codex_updated_to, operation.toVersion.orEmpty())
    "rolled-back" -> stringResource(R.string.gateway_settings_update_failed_the_previous_runtime_is)
    "canceled" -> stringResource(R.string.gateway_settings_runtime_update_canceled)
    "failed" -> stringResource(R.string.gateway_settings_runtime_update_failed)
    "waiting-for-turns" -> stringResource(R.string.gateway_settings_waiting_for_codex_to_finish_what_it_is, number(operation.activeTurns ?: 0))
    else -> stringResource(R.string.gateway_settings_updating_codex)
}

/** Asks Anthropic for its models again. */
@Composable
internal fun AnthropicCatalogRow(busy: Boolean, onRefresh: () -> Unit) = CardButton(stringResource(R.string.gateway_settings_refresh_model_list), !busy, onRefresh)

/** Claude Code on the gateway's computer: whether it is ready, and what to do there when it is not. */
@Composable
internal fun ClaudeCodeCard(status: ClaudeCodeBackendStatus, busy: Boolean, onRefresh: () -> Unit) {
    val ready = status.state == ClaudeCodeBackendStatus.State.READY
    ExtraCard {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            BackendBrandIcon("claude-code", size = 20.dp)
            Column {
                CardTitle(claudeCodeTitle(status))
                if (ready) {
                    Note(stringResource(R.string.gateway_settings_models, number(status.models.orEmpty().size)))
                } else {
                    (status.reason ?: status.runtime?.reason)?.let { Note(it) }
                }
            }
        }
        claudeCodeStep(status.state)?.let { (step, command) ->
            Text(step, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textPrimary)
            CopyRow(command)
        }
        Note(stringResource(R.string.gateway_settings_omnesis_runs_your_installed_claude_code))
        CardButton(if (ready) stringResource(R.string.gateway_settings_refresh_model_list) else stringResource(R.string.gateway_settings_check_again), !busy, onRefresh)
    }
}

@Composable
private fun claudeCodeTitle(status: ClaudeCodeBackendStatus): String = when (status.state) {
    ClaudeCodeBackendStatus.State.READY -> stringResource(R.string.gateway_settings_claude_code_is_connected)
    ClaudeCodeBackendStatus.State.CHECKING -> stringResource(R.string.gateway_settings_checking_claude_code_on_the_gateway)
    ClaudeCodeBackendStatus.State.NOT_INSTALLED -> stringResource(R.string.gateway_settings_claude_code_is_not_installed_on_the)
    ClaudeCodeBackendStatus.State.OUTDATED -> stringResource(R.string.gateway_settings_claude_code_is_too_old_for_omnesis, status.runtime?.version.orEmpty())
    ClaudeCodeBackendStatus.State.SIGNED_OUT -> stringResource(R.string.gateway_settings_claude_code_is_not_signed_in)
    ClaudeCodeBackendStatus.State.UNAVAILABLE -> stringResource(R.string.gateway_settings_claude_code_is_signed_in_but)
}

/** What to do on the gateway's computer, and the command to run there. */
@Composable
private fun claudeCodeStep(state: ClaudeCodeBackendStatus.State): Pair<String, String>? = when (state) {
    ClaudeCodeBackendStatus.State.NOT_INSTALLED ->
        stringResource(R.string.gateway_settings_install_claude_code_on_the_machine_that) to "claude auth login"
    ClaudeCodeBackendStatus.State.OUTDATED -> stringResource(R.string.gateway_settings_on_the_gateway_host_run_this_command) to "claude update"
    ClaudeCodeBackendStatus.State.SIGNED_OUT ->
        stringResource(R.string.gateway_settings_on_the_gateway_host_run_this_command_2) to "claude auth login"
    else -> null
}

@HiltViewModel
class EnclaveProofViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    private val resource = GatewaySettingsResource<BackendAttestation>()
    val state = resource.state

    suspend fun load(key: String) {
        val client = session.session?.gatewaySettings ?: return
        resource.load { client.backendAttestation(key, verifyAgain = false) }
    }

    fun verify(key: String) {
        val client = session.session?.gatewaySettings ?: return
        viewModelScope.launch { resource.perform("verify") { client.backendAttestation(key, verifyAgain = true) } }
    }
}

/** What the gateway checked about a confidential backend's enclave before sending it anything. */
@Composable
internal fun EnclaveProofCard(backendKey: String, vm: EnclaveProofViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(backendKey) { vm.load(backendKey) }
    EnclaveProofContent(state, onVerify = { vm.verify(backendKey) })
}

@Composable
internal fun EnclaveProofContent(state: GatewaySettingsResource.State<BackendAttestation>, onVerify: () -> Unit = {}) {
    val value = state.value
    if (value == null) {
        // A gateway that keeps no proof has none to show.
        val error = state.loadError?.takeUnless { it is GatewayException.NotFound } ?: return
        return ExtraCard { Note(gatewayErrorKind(error).detail("load the enclave's proof"), Tone.DANGER) }
    }
    val c = OmTheme.colors
    val context = LocalContext.current
    val (title, tone) = when (value.state) {
        "verified" -> stringResource(R.string.gateway_settings_verified_enclave) to c.success
        "failed" -> stringResource(R.string.gateway_settings_enclave_not_verified_nothing_is_sent) to c.danger
        else -> stringResource(R.string.gateway_settings_enclave_not_verified_yet) to c.warning
    }
    ExtraCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Icon(if (value.state == "verified") Icons.Outlined.VerifiedUser else Icons.Outlined.GppMaybe, null, tint = tone, modifier = Modifier.size(20.dp))
            Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = tone)
        }
        Note(stringResource(R.string.gateway_settings_requests_to_this_backend_are_encrypted))
        Fact(stringResource(R.string.gateway_settings_enclave), value.enclaveHost)
        Fact(stringResource(R.string.gateway_settings_code_release), listOfNotNull(value.configRepo, value.releaseTag).joinToString(" "))
        Fact(stringResource(R.string.gateway_settings_release_digest), value.releaseDigest)
        Fact(stringResource(R.string.gateway_settings_measured_code), value.enclaveFingerprint)
        Fact(stringResource(R.string.gateway_settings_verified), gatewayTime(value.verifiedAt))
        Fact(stringResource(R.string.gateway_settings_verifier), listOfNotNull(value.verifier?.name, value.verifier?.version).joinToString(" "))
        value.steps.orEmpty().toSortedMap().forEach { (name, step) -> ProofStep(name, step) }
        if (value.state != "verified") value.error?.let { Note(it, Tone.DANGER) }
        state.failure?.let { Note(gatewayErrorKind(it).detail("verify the enclave"), Tone.DANGER) }
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            CardButton(if (state.busy == null) stringResource(R.string.gateway_settings_verify_again) else stringResource(R.string.gateway_settings_verifying), state.busy == null, onVerify)
            val report = value.report
            if (value.state != "pending" && report != null) CardButton(stringResource(R.string.gateway_settings_share_evidence), true) { shareEvidence(context, report) }
        }
    }
}

@Composable
private fun Fact(name: String, value: String?) {
    if (value.isNullOrEmpty()) return
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
        Text(name, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textPrimary)
        Text(
            value,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = OmTheme.colors.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ProofStep(name: String, step: BackendAttestation.Step) {
    val c = OmTheme.colors
    val title = when (name) {
        "envelope" -> stringResource(R.string.gateway_settings_the_attestation_document_answers_this)
        "provenance" -> stringResource(R.string.gateway_settings_checked_the_releases_signature_and)
        "quote" -> stringResource(R.string.gateway_settings_checked_the_hardwares_attestation)
        "policy" -> stringResource(R.string.gateway_settings_the_running_code_matches_the_release)
        else -> name
    }
    val (symbol, tint) = when (step.status) {
        "success" -> Icons.Outlined.Check to c.success
        "failed" -> Icons.Outlined.Close to c.danger
        else -> Icons.Outlined.HourglassEmpty to c.textMuted
    }
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Icon(symbol, null, tint = tint, modifier = Modifier.size(16.dp))
        Text(listOfNotNull(title, step.error).joinToString(" — "), style = MaterialTheme.typography.bodySmall, color = c.textPrimary)
    }
}

private val evidenceFormat = Json { prettyPrint = true }

/** The provider's own document, as text the owner can keep. */
private fun shareEvidence(context: Context, report: JsonElement) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain")
        .putExtra(Intent.EXTRA_TEXT, evidenceFormat.encodeToString(JsonElement.serializer(), report))
    context.startActivity(Intent.createChooser(send, null))
}
