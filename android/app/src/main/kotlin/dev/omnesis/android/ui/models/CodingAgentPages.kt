// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.ClaudeCodeBackendStatus
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.CodexLoginFlow
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedConfirmButton
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.SheetConfirm
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.ValueRow
import dev.omnesis.android.ui.settings.gateway.CodeRow
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.gatewayTime
import dev.omnesis.android.ui.settings.gateway.number

/** Codex on the gateway's computer: signing it in to OpenAI, its program, and removing it. */
@Composable
fun CodexScreen(onBack: () -> Unit, onOpenSettings: () -> Unit = {}, vm: BackendsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val notice by vm.notice.collectAsStateWithLifecycle()
    val flow by vm.codexLoginFlow.collectAsStateWithLifecycle()
    BackendPageFrame("Codex", state, vm, onBack, onOpenSettings) { overview, leave ->
        val status = overview.inference.codex
        LeaveOnceRemoved(gone = status?.configured != true, notice, onBack) { onRemoving ->
            CodexContent(
                status = status,
                flow = flow,
                notice = notice,
                busy = busy,
                onBack = leave,
                onStartLogin = vm::startCodexLogin,
                onCheckLogin = vm::checkCodexLogin,
                onCancelLogin = vm::cancelCodexLogin,
                onRefresh = vm::refreshCodex,
                onRemove = {
                    onRemoving()
                    vm.removeCodex()
                },
                onDismissNotice = vm::dismissNotice,
                runtime = { CodexRuntimeCard(onChanged = vm::load) },
            )
        }
    }
}

@Composable
fun CodexContent(
    status: CodexBackendStatus?,
    flow: CodexLoginFlow? = null,
    notice: BackendsViewModel.Notice? = null,
    busy: Boolean = false,
    onBack: () -> Unit = {},
    onStartLogin: () -> Unit = {},
    onCheckLogin: () -> Unit = {},
    onCancelLogin: () -> Unit = {},
    onRefresh: () -> Unit = {},
    onRemove: () -> Unit = {},
    onDismissNotice: () -> Unit = {},
    /** Codex's own program, on a gateway that can update it. */
    runtime: @Composable () -> Unit = {},
) {
    var confirming by remember { mutableStateOf(false) }
    // Which of these was asked for last, so that it is the one that shows it is working.
    var asked by remember { mutableStateOf("") }
    fun ask(name: String, action: () -> Unit) {
        asked = name
        action()
    }
    val health = status?.let(::codexHealth) ?: Health.NOT_CONFIGURED
    GatewaySettingsPage(stringResource(R.string.backends_coding_agent), onBack) {
        notice?.let { NoticeCard(it.text, it.ok, onDismissNotice) }
        PageHeader(
            "Codex",
            detail = status?.reason?.ifBlank { null } ?: stringResource(R.string.backends_codex_about).takeIf { health != Health.CONNECTED },
        ) { StatusLine(health.label(), health.color()) }
        if (flow?.status == "pending") {
            CodexLogin(
                flow,
                busy,
                checking = busy && asked == "check",
                onCheck = { ask("check", onCheckLogin) },
                onCancel = { ask("cancel", onCancelLogin) },
            )
        } else if (health != Health.CONNECTED) {
            GroupedConfirmButton(
                SheetConfirm(
                    stringResource(if (status?.loggedIn == true) R.string.backends_codex_login_again else R.string.backends_codex_login),
                    enabled = !busy,
                    onConfirm = { ask("login", onStartLogin) },
                ),
                Modifier.fillMaxWidth(),
            )
        }
        GroupedSection {
            if (status != null && health == Health.CONNECTED) ValueRow(stringResource(R.string.models_title), number(status.models.size))
            status?.let(::codexRuntimeMeta)?.let { GroupedRow(stringResource(R.string.backends_codex_program), it) }
            gatewayTime(status?.refreshedAt)?.let { GroupedRow(stringResource(R.string.backends_last_checked), it) }
            ActionRow(
                stringResource(R.string.backends_check_status),
                enabled = !busy,
                busy = busy && asked == "refresh",
                onClick = { ask("refresh", onRefresh) },
            )
            if (health == Health.CONNECTED && flow?.status != "pending") {
                ActionRow(
                    stringResource(R.string.backends_codex_login_again),
                    enabled = !busy,
                    busy = busy && asked == "login",
                    onClick = { ask("login", onStartLogin) },
                )
            }
        }
        runtime()
        if (status?.configured == true) {
            GroupedSection {
                ActionRow(
                    stringResource(R.string.backends_codex_remove),
                    enabled = !busy,
                    danger = true,
                    busy = busy && asked == "remove",
                ) { confirming = true }
            }
        }
    }
    if (confirming) {
        Confirm(
            title = stringResource(R.string.backends_codex_remove_title),
            text = stringResource(R.string.backends_codex_remove_text),
            action = stringResource(R.string.models_remove),
            onDismiss = { confirming = false },
        ) { ask("remove", onRemove) }
    }
}

/** Where to sign in to OpenAI, and the code to give there. */
@Composable
private fun CodexLogin(flow: CodexLoginFlow, busy: Boolean, checking: Boolean, onCheck: () -> Unit, onCancel: () -> Unit) {
    val browser = LocalUriHandler.current
    val expires = flow.expiresAt?.ifBlank { null }?.let { gatewayTime(it) ?: it }
    GroupedSection(
        header = stringResource(R.string.backends_codex_login),
        footer = expires?.let { stringResource(R.string.backends_codex_code_expires, it) },
    ) {
        flow.userCode?.takeIf { it.isNotBlank() }?.let { CodeRow(it, stringResource(R.string.backends_codex_code)) }
        flow.verificationUri?.takeIf { it.isNotBlank() }?.let { page ->
            ActionRow(stringResource(R.string.backends_codex_open_login), enabled = !busy) { browser.openUri(page) }
        }
        ActionRow(stringResource(R.string.backends_codex_check_login), enabled = !busy, busy = checking, onClick = onCheck)
        GroupedRow(stringResource(R.string.settings_cancel), enabled = !busy, onClick = onCancel)
    }
}

/** Which Codex program the gateway runs, and how it learned of its models. */
private fun codexRuntimeMeta(status: CodexBackendStatus): String? {
    val runtime = status.runtime ?: return status.discovery
    val source = if (runtime.source == "managed") {
        runtime.packageVersion?.let { "@openai/codex $it" } ?: "managed"
    } else {
        "override"
    }
    return listOfNotNull(source, runtime.version?.let { "CLI $it" }, status.discovery).joinToString(" · ")
}

/** Claude Code on the gateway's computer. */
@Composable
fun ClaudeCodeScreen(onBack: () -> Unit, onOpenSettings: () -> Unit = {}, vm: BackendsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val notice by vm.notice.collectAsStateWithLifecycle()
    BackendPageFrame("Claude Code", state, vm, onBack, onOpenSettings) { overview, leave ->
        ClaudeCodeContent(overview.inference.claudeCode, notice, busy, leave, vm::refreshClaudeCode, vm::dismissNotice)
    }
}

@Composable
fun ClaudeCodeContent(
    status: ClaudeCodeBackendStatus?,
    notice: BackendsViewModel.Notice? = null,
    busy: Boolean = false,
    onBack: () -> Unit = {},
    onRefresh: () -> Unit = {},
    onDismissNotice: () -> Unit = {},
) = GatewaySettingsPage(stringResource(R.string.backends_coding_agent), onBack) {
    notice?.let { NoticeCard(it.text, it.ok, onDismissNotice) }
    if (status == null) {
        PageHeader("Claude Code", detail = stringResource(R.string.backends_gone))
        return@GatewaySettingsPage
    }
    val health = claudeCodeHealth(status)
    PageHeader(
        "Claude Code",
        detail = (status.reason ?: status.runtime?.reason)?.takeIf { it.isNotBlank() && health != Health.CONNECTED },
    ) { StatusLine(if (health == Health.CONNECTED) health.label() else claudeCodeTitle(status), health.color()) }
    ClaudeCodeCard(status, busy, onRefresh)
}
