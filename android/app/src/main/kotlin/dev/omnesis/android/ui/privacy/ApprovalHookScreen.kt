// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.DisclosureRow
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.common.joinedAbove
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone

private const val EXAMPLE_URL = "https://approvals.example.org/omnesis"
private const val APPROVAL_HOOK_DOCS = "https://omnesis.dev/docs/connect#approval-hook"

/** What the approval hook screen can ask for. */
internal class ApprovalHookActions(
    val back: () -> Unit = {},
    val retry: () -> Unit = {},
    val openSettings: () -> Unit = {},
    val edit: () -> Unit = {},
    val cancel: () -> Unit = {},
    val change: (ApprovalHookForm) -> Unit = {},
    val save: () -> Unit = {},
    val rotate: () -> Unit = {},
    val disable: () -> Unit = {},
    val forgetCredential: () -> Unit = {},
)

/**
 * The service the owner lets decide pending privacy approvals: where it is, how its decisions are
 * checked, and the credential shown once when it is set up or replaced.
 */
@Composable
fun ApprovalHookScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
    vm: ApprovalHookViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(vm) {
        vm.load()
        onPauseOrDispose { }
    }
    ApprovalHookContent(
        state,
        ApprovalHookActions(
            back = onBack,
            retry = vm::load,
            openSettings = onOpenSettings,
            edit = vm::edit,
            cancel = vm::cancelEditing,
            change = vm::change,
            save = vm::save,
            rotate = vm::rotate,
            disable = vm::disable,
            forgetCredential = vm::forgetCredential,
        ),
    )
}

private enum class HookConfirmation { REPLACE, ROTATE, DISABLE }

@Composable
internal fun ApprovalHookContent(state: ApprovalHookUiState, actions: ApprovalHookActions) {
    var confirmation by rememberSaveable { mutableStateOf<HookConfirmation?>(null) }
    val title = stringResource(R.string.approval_hook_title)
    val settings = state.settings
    val error = state.error
    when {
        settings != null -> GatewaySettingsPage(title, actions.back) {
            Hook(state, settings, actions) { confirmation = it }
        }
        state.unsupported || (error != null && needsHttps(error)) -> GatewaySettingsPage(title, actions.back) {
            PageNote(stringResource(if (state.unsupported) R.string.approval_hook_unsupported else R.string.approval_hook_https_required))
        }
        else -> GatewaySettingsScaffold(title, actions.back) { modifier ->
            if (error == null) LoadingView(modifier, style = LoadingStyle.Detail, label = stringResource(R.string.approval_hook_loading))
            else GatewayErrorView("load the approval hook", error, onRetry = actions.retry, onOpenSettings = actions.openSettings, modifier = modifier)
        }
    }
    confirmation?.let { asked ->
        val (question, confirm, body) = when (asked) {
            HookConfirmation.REPLACE -> Triple(R.string.approval_hook_replace_title, R.string.approval_hook_replace, R.string.hook_replace_body)
            HookConfirmation.ROTATE -> Triple(R.string.hook_replace_title, R.string.approval_hook_replace, R.string.hook_replace_body)
            HookConfirmation.DISABLE -> Triple(R.string.approval_hook_off_title, R.string.approval_hook_turn_off, R.string.approval_hook_off_body)
        }
        Confirm(stringResource(question), stringResource(body), stringResource(confirm), onDismiss = { confirmation = null }) {
            when (asked) {
                HookConfirmation.REPLACE -> actions.save()
                HookConfirmation.ROTATE -> actions.rotate()
                HookConfirmation.DISABLE -> actions.disable()
            }
        }
    }
}

/** What a page is about, on its background, when its bar already names it. */
@Composable
internal fun PageNote(text: String) = Text(
    text,
    Modifier.padding(horizontal = OmSpacing.xs),
    style = MaterialTheme.typography.bodyMedium,
    color = OmTheme.colors.textSecondary,
)

@Composable
private fun ColumnScope.Hook(state: ApprovalHookUiState, settings: ApprovalHookSettings, actions: ApprovalHookActions, confirm: (HookConfirmation) -> Unit) {
    val c = OmTheme.colors
    val filling = state.credential == null && state.editing
    // A form that could not be saved says so under its button.
    state.notice?.takeIf { !(it.failed && filling) }?.let { PolicyNoticeGroup(it) }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Box(Modifier.padding(horizontal = OmSpacing.xs)) {
            StatusLine(stringResource(if (settings.enabled) R.string.gateway_settings_on else R.string.gateway_settings_off), if (settings.enabled) c.success else c.textSecondary)
        }
        PageNote(stringResource(R.string.approval_hook_warning))
    }
    when {
        state.credential != null -> GroupedSection(stringResource(R.string.hook_save_password), stringResource(R.string.approval_hook_credential_body)) {
            CopyRow(state.credential, stringResource(R.string.hook_password), secret = true)
            ActionRow(stringResource(R.string.approval_hook_credential_done), onClick = actions.forgetCredential)
        }
        state.editing -> HookForm(state, settings, actions) { confirm(HookConfirmation.REPLACE) }
        else -> SavedHook(settings, enabled = !state.busy, onEdit = actions.edit, onRotate = { confirm(HookConfirmation.ROTATE) })
    }
    HookScope()
    if (settings.enabled && state.credential == null && !state.editing) GroupedSection {
        ActionRow(stringResource(R.string.hook_turn_off_ask), enabled = !state.busy, danger = true) { confirm(HookConfirmation.DISABLE) }
    }
}

@Composable
private fun SavedHook(settings: ApprovalHookSettings, enabled: Boolean, onEdit: () -> Unit, onRotate: () -> Unit) = GroupedSection {
    val publicKey = settings.publicKey
    CopyRow(settings.url.orEmpty(), stringResource(R.string.hook_service_address))
    if (publicKey == null) GroupedRow(stringResource(R.string.hook_password_only), stringResource(R.string.hook_password_only_help))
    else DisclosureRow(stringResource(R.string.hook_signed), stringResource(R.string.hook_signed_help)) {
        GroupedContent(Modifier.joinedAbove()) {
            SelectionContainer { Text(publicKey, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace), color = OmTheme.colors.textSecondary) }
        }
    }
    ActionRow(stringResource(R.string.hook_change_ask), enabled = enabled, onClick = onEdit)
    ActionRow(stringResource(R.string.hook_replace_ask), enabled = enabled, onClick = onRotate)
}

@Composable
private fun ColumnScope.HookForm(state: ApprovalHookUiState, settings: ApprovalHookSettings, actions: ApprovalHookActions, onReplace: () -> Unit) {
    val form = state.form
    val enabled = !state.busy
    GroupedSection(stringResource(R.string.hook_service_address), stringResource(R.string.approval_hook_url_hint)) {
        GroupedContent { 
            GroupedTextField(
                stringResource(R.string.hook_service_address), form.url, { actions.change(form.url(it)) },
                placeholder = EXAMPLE_URL, enabled = enabled, showsLabel = false, keyboardType = KeyboardType.Uri,
            )
        }
    }
    GroupedSection(stringResource(R.string.hook_checked_title)) {
        PickRow(stringResource(R.string.hook_signed), form.signed, enabled, stringResource(R.string.approval_hook_signed_hint)) { actions.change(form.signed(true)) }
        PickRow(stringResource(R.string.hook_password_only), !form.signed, enabled, stringResource(R.string.hook_password_only_help)) { actions.change(form.signed(false)) }
    }
    if (form.signed) GroupedSection(stringResource(R.string.hook_public_key), stringResource(R.string.approval_hook_key_hint)) {
        GroupedContent {
            GroupedTextField(
                stringResource(R.string.hook_public_key), form.publicKey, { actions.change(form.publicKey(it)) },
                placeholder = "-----BEGIN PUBLIC KEY-----", lines = 4, enabled = enabled, showsLabel = false,
                keyboardType = KeyboardType.Ascii, monospace = true,
            )
        }
    }
    GroupedSection(footer = stringResource(R.string.hook_saving_help).takeIf { settings.enabled }) {
        ToggleRow(stringResource(R.string.approval_hook_trust), form.trusted, enabled) { actions.change(form.copy(trusted = it)) }
        ActionRow(
            stringResource(if (settings.enabled) R.string.policy_save else R.string.approval_hook_turn_on),
            enabled = state.canSubmit || state.busy, busy = state.busy, onClick = if (settings.enabled) onReplace else actions.save,
        )
        state.notice?.takeIf { it.failed }?.let { NoteRow(it.message.text(), Tone.DANGER, joined = true) }
        if (settings.enabled) ActionRow(stringResource(R.string.access_action_cancel), enabled = enabled, onClick = actions.cancel)
    }
}

/** What the hook can and cannot decide. */
@Composable
private fun HookScope() {
    val links = LocalUriHandler.current
    GroupedSection(stringResource(R.string.approval_hook_scope_title)) {
        NoteRow(stringResource(R.string.approval_hook_scope_held))
        NoteRow(stringResource(R.string.approval_hook_scope_yours))
        NoteRow(stringResource(R.string.approval_hook_scope_both))
        ActionRow(stringResource(R.string.approval_hook_docs)) { runCatching { links.openUri(APPROVAL_HOOK_DOCS) } }
    }
}
