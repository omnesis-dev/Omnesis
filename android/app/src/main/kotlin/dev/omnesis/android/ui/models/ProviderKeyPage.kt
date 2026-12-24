// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ModelCredentialEntry
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.GroupedSheetBody
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.SheetConfirm
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage

/** The key of one provider that the gateway knows by name. */
@Composable
fun ProviderKeyScreen(fileKey: String, onBack: () -> Unit, onOpenSettings: () -> Unit = {}, vm: BackendsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val credentials by vm.credentials.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val notice by vm.notice.collectAsStateWithLifecycle()
    BackendPageFrame(stringResource(R.string.backends_provider_key), state, vm, onBack, onOpenSettings) { _, leave ->
        ProviderKeyContent(
            entry = credentials.firstOrNull { it.fileKey == fileKey },
            notice = notice,
            busy = busy,
            onBack = leave,
            onSave = { vm.setCredentials(fileKey, it) },
            onRefreshModels = vm::refreshAnthropic,
            onClear = { vm.clearCredentials(fileKey) },
            onDismissNotice = vm::dismissNotice,
        )
    }
}

@Composable
fun ProviderKeyContent(
    entry: ModelCredentialEntry?,
    notice: BackendsViewModel.Notice? = null,
    busy: Boolean = false,
    onBack: () -> Unit = {},
    onSave: (Map<String, String>) -> Unit = {},
    onRefreshModels: () -> Unit = {},
    onClear: () -> Unit = {},
    onDismissNotice: () -> Unit = {},
) {
    var editing by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    // Which row was asked for last, so that it is the one that shows it is working.
    var asked by remember { mutableStateOf("") }
    GatewaySettingsPage(stringResource(R.string.backends_provider_key), onBack) {
        if (entry == null) return@GatewaySettingsPage
        val c = OmTheme.colors
        notice?.let { NoticeCard(it.text, it.ok, onDismissNotice) }
        PageHeader(entry.providerName, detail = stringResource(R.string.backends_key_about, entry.providerName)) {
            StatusLine(
                stringResource(if (entry.configured) R.string.backends_key_set else R.string.backends_key_not_set),
                if (entry.configured) c.success else c.textSecondary,
            )
        }
        GroupedSection {
            ActionRow(
                stringResource(if (entry.configured) R.string.backends_replace_key else R.string.backends_set_key),
                enabled = !busy,
                busy = busy && asked == "save",
            ) { editing = true }
            if (entry.configured && entry.providerType == "anthropic") {
                ActionRow(
                    stringResource(R.string.gateway_settings_refresh_model_list),
                    enabled = !busy,
                    busy = busy && asked == "refresh",
                ) {
                    asked = "refresh"
                    onRefreshModels()
                }
            }
        }
        if (entry.configured) {
            GroupedSection {
                ActionRow(
                    stringResource(R.string.backends_clear_key),
                    enabled = !busy,
                    danger = true,
                    busy = busy && asked == "clear",
                ) { confirming = true }
            }
        }
    }
    if (entry != null && editing) {
        GroupedSheet({ editing = false }) {
            SetCredentialForm(
                entry,
                onSave = {
                    editing = false
                    asked = "save"
                    onSave(it)
                },
                onCancel = { editing = false },
            )
        }
    }
    if (entry != null && confirming) {
        Confirm(
            title = stringResource(R.string.backends_clear_key_title),
            text = stringResource(R.string.backends_clear_key_text, entry.providerName),
            action = stringResource(R.string.backends_clear_key),
            onDismiss = { confirming = false },
        ) {
            asked = "clear"
            onClear()
        }
    }
}

/** What a provider asks for, one field each. It can be saved once every field is filled in the way the provider writes it. */
@Composable
fun SetCredentialForm(
    entry: ModelCredentialEntry,
    onSave: (Map<String, String>) -> Unit = {},
    onCancel: () -> Unit = {},
) {
    val values = remember { mutableStateMapOf<String, String>() }
    val valid = ModelManagement.validateCredentialFields(values, entry.spec) as? ModelManagement.CredentialValidation.Valid
    GroupedSheetBody(
        title = entry.providerName,
        cancelTitle = stringResource(R.string.settings_cancel),
        onCancel = onCancel,
        detail = stringResource(R.string.backends_key_about, entry.providerName),
        confirm = SheetConfirm(stringResource(R.string.settings_save), enabled = valid != null) { valid?.let { onSave(it.cleaned) } },
    ) {
        GroupedSection {
            entry.spec.fields.forEach { field ->
                FormField(
                    field.label,
                    values[field.name].orEmpty(),
                    placeholder = field.placeholder.orEmpty(),
                    secret = field.secret == true,
                    hint = field.patternHint,
                ) { values[field.name] = it }
            }
        }
    }
}
