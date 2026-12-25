// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.ProviderLogos
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.BackendConfig
import dev.omnesis.android.transport.dto.ClaudeCodeBackendStatus
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.ModelCredentialEntry
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.GroupedColumn
import dev.omnesis.android.ui.settings.gateway.NoteRow

/**
 * What serves the gateway's models: the coding agents on its computer, the model servers it calls, and the keys of
 * the providers it knows. Each is one row that says how it is doing and opens a page of its own.
 *
 * A key is only ever sent. The gateway says whether it has one, never what it is.
 *
 * The list and its pages share one [BackendsViewModel], scoped by the caller to the list's own entry, so the result of
 * a test is still there when its page is opened again.
 */
@Composable
fun BackendsScreen(
    onBack: () -> Unit,
    onOpenDetail: (String) -> Unit = {},
    onOpenCodex: () -> Unit = {},
    onOpenClaudeCode: () -> Unit = {},
    onOpenProviderKey: (String) -> Unit = {},
    onOpenSettings: () -> Unit = {},
    vm: BackendsViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val credentials by vm.credentials.collectAsStateWithLifecycle()
    val notice by vm.notice.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val probes by vm.probes.collectAsStateWithLifecycle()
    val logos by vm.logos.collectAsStateWithLifecycle()
    // What happened on this page is not about the one that opens.
    fun open(page: () -> Unit) {
        vm.dismissNotice()
        page()
    }
    ProviderLogos(logos) {
        BackendsContent(
            state = state,
            credentials = credentials,
            notice = notice,
            busy = busy,
            probes = probes,
            onBack = onBack,
            onRetry = vm::load,
            onOpenSettings = onOpenSettings,
            onOpenDetail = { key -> open { onOpenDetail(key) } },
            onOpenCodex = { open(onOpenCodex) },
            onOpenClaudeCode = { open(onOpenClaudeCode) },
            onOpenProviderKey = { key -> open { onOpenProviderKey(key) } },
            onAdd = vm::add,
            onDismissNotice = vm::dismissNotice,
        )
    }
}

@Composable
fun BackendsContent(
    state: Loadable<ModelsOverview>,
    credentials: List<ModelCredentialEntry> = emptyList(),
    notice: BackendsViewModel.Notice? = null,
    busy: Boolean = false,
    probes: Map<String, BackendsViewModel.ProbeState> = emptyMap(),
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenDetail: (String) -> Unit = {},
    onOpenCodex: () -> Unit = {},
    onOpenClaudeCode: () -> Unit = {},
    onOpenProviderKey: (String) -> Unit = {},
    onAdd: (String, BackendConfig) -> Unit = { _, _ -> },
    onDismissNotice: () -> Unit = {},
) {
    var showAddSheet by remember { mutableStateOf(false) }
    GatewaySettingsScaffold(stringResource(R.string.backends_title), onBack) { modifier ->
        when (state) {
            Loadable.Loading -> LoadingView(modifier, style = LoadingStyle.Cards, label = stringResource(R.string.backends_loading))
            is Loadable.Error -> GatewayErrorView(
                context = "load backends",
                error = state.throwable,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = modifier,
            )
            is Loadable.Content -> GroupedColumn(modifier) {
                val inference = state.value.inference
                val shared = stringResource(R.string.backends_footer)
                notice?.let { NoticeCard(it.text, it.ok, onDismissNotice) }
                CodingAgents(inference.codex?.takeIf { it.configured }, inference.claudeCode, onOpenCodex, onOpenClaudeCode)
                GroupedSection(
                    header = stringResource(R.string.backends_servers),
                    footer = shared.takeIf { credentials.isEmpty() },
                ) {
                    val servers = ModelManagement.httpBackends(state.value)
                    if (servers.isEmpty()) NoteRow(stringResource(R.string.backends_none))
                    servers.forEach { row -> BackendRow(row, probes[row.key]) { onOpenDetail(row.key) } }
                    ActionRow(
                        stringResource(R.string.backends_add),
                        icon = Icons.Outlined.Add,
                        enabled = !busy,
                        onClick = { showAddSheet = true },
                    )
                }
                if (credentials.isNotEmpty()) {
                    GroupedSection(header = stringResource(R.string.backends_keys), footer = shared) {
                        credentials.forEach { entry ->
                            GroupedRow(
                                entry.providerName,
                                value = stringResource(if (entry.configured) R.string.backends_key_set else R.string.backends_key_not_set),
                                leading = { RowBrand(entry.providerType) },
                                opensPage = true,
                                onClick = { onOpenProviderKey(entry.fileKey) },
                            )
                        }
                    }
                }
            }
        }
    }

    if (showAddSheet) {
        val overview = (state as? Loadable.Content)?.value
        GroupedSheet({ showAddSheet = false }) {
            AddBackendForm(
                presets = overview?.providers.orEmpty(),
                codex = overview?.inference?.codex,
                onAdd = { name, config ->
                    showAddSheet = false
                    onAdd(name, config)
                },
                onConfigureCodex = {
                    showAddSheet = false
                    onOpenCodex()
                },
                onCancel = { showAddSheet = false },
            )
        }
    }
}

/** Coding agents on the gateway's computer whose models Omnesis can use. */
@Composable
private fun CodingAgents(
    codex: CodexBackendStatus?,
    claudeCode: ClaudeCodeBackendStatus?,
    onOpenCodex: () -> Unit,
    onOpenClaudeCode: () -> Unit,
) {
    if (codex == null && claudeCode == null) return
    GroupedSection(header = stringResource(R.string.backends_coding_agents)) {
        codex?.let {
            val status = codexHealth(it)
            GroupedRow(
                "Codex",
                caption = if (status == Health.CONNECTED) modelCount(it.models.size) else it.reason?.ifBlank { null },
                value = status.label(),
                valueColor = status.rowColor(),
                leading = { RowBrand("codex") },
                opensPage = true,
                onClick = onOpenCodex,
            )
        }
        claudeCode?.let {
            val status = claudeCodeHealth(it)
            GroupedRow(
                "Claude Code",
                caption = when (status) {
                    Health.CONNECTED -> modelCount(it.models.orEmpty().size)
                    Health.CHECKING -> null
                    else -> claudeCodeTitle(it)
                },
                value = status.label(),
                valueColor = status.rowColor(),
                leading = { RowBrand("claude-code") },
                opensPage = true,
                onClick = onOpenClaudeCode,
            )
        }
    }
}

@Composable
private fun BackendRow(row: ModelManagement.BackendRow, probe: BackendsViewModel.ProbeState?, onOpen: () -> Unit) {
    val health = if (probe == BackendsViewModel.ProbeState.Probing) Health.CHECKING else backendHealth(row)
    GroupedRow(
        row.key,
        caption = row.displayUrl?.let(ModelManagement::displayHost),
        value = health?.label() ?: stringResource(R.string.backends_decisions_only).takeIf { row.decisionOnly },
        valueColor = health?.rowColor(),
        titleMark = shieldMark(row.status.isConfidential),
        note = row.status.reason?.takeIf { row.decisionOnly && it.isNotBlank() },
        leading = { RowBrand(row.key) },
        opensPage = true,
        onClick = onOpen,
    )
}

/** How something that serves models is doing. */
internal enum class Health { CONNECTED, CHECKING, NO_MODEL_LIST, UNREACHABLE, KEY_UNREADABLE, NEEDS_ATTENTION, NOT_CONFIGURED }

@Composable
internal fun Health.label(): String = stringResource(
    when (this) {
        Health.CONNECTED -> R.string.backends_connected
        Health.CHECKING -> R.string.gateway_settings_checking
        Health.NO_MODEL_LIST -> R.string.backends_no_model_list
        Health.UNREACHABLE -> R.string.backends_unreachable
        Health.KEY_UNREADABLE -> R.string.backends_key_unreadable
        Health.NEEDS_ATTENTION -> R.string.models_needs_attention
        Health.NOT_CONFIGURED -> R.string.models_not_configured
    },
)

@Composable
internal fun Health.color(): Color = when (this) {
    Health.CONNECTED -> OmTheme.colors.success
    Health.CHECKING, Health.NOT_CONFIGURED -> OmTheme.colors.textSecondary
    Health.UNREACHABLE, Health.KEY_UNREADABLE -> OmTheme.colors.danger
    Health.NO_MODEL_LIST, Health.NEEDS_ATTENTION -> OmTheme.colors.warning
}

/** In a list only what needs a look has a colour. */
@Composable
private fun Health.rowColor(): Color? = if (this == Health.CONNECTED) null else color()

/**
 * How a model server is doing. One with only a decision API has no model list to be reached for, so nothing is known
 * about it unless its key cannot be read.
 */
internal fun backendHealth(row: ModelManagement.BackendRow): Health? = when {
    row.decisionOnly -> Health.KEY_UNREADABLE.takeIf { row.status.status == "unreachable" }
    row.status.status == "ok" -> Health.CONNECTED
    // It answered, but not with its models. A model can still be named by hand.
    row.status.status == "reachable" -> Health.NO_MODEL_LIST
    row.status.status == "unreachable" -> Health.UNREACHABLE
    row.status.status == "probing" -> Health.CHECKING
    else -> null
}

internal fun codexHealth(status: CodexBackendStatus): Health = when {
    status.status == "ok" && status.loggedIn -> Health.CONNECTED
    status.status == "probing" -> Health.CHECKING
    status.configured -> Health.NEEDS_ATTENTION
    else -> Health.NOT_CONFIGURED
}

internal fun claudeCodeHealth(status: ClaudeCodeBackendStatus): Health = when (status.state) {
    ClaudeCodeBackendStatus.State.READY -> Health.CONNECTED
    ClaudeCodeBackendStatus.State.CHECKING -> Health.CHECKING
    else -> Health.NEEDS_ATTENTION
}

@Composable
internal fun modelCount(count: Int): String = pluralStringResource(R.plurals.models_count, count, count)
