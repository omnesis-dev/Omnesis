// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import dev.omnesis.android.ui.common.GatewayErrorView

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
    PolicyScaffold(title = stringResource(R.string.approval_hook_title), onBack = actions.back) { padding ->
        val settings = state.settings
        val error = state.error
        when {
            settings != null || state.unsupported || (error != null && needsHttps(error)) -> Column(
                Modifier
                    .padding(padding)
                    .consumeWindowInsets(padding)
                    .imePadding()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.lg),
            ) {
                state.notice?.let { PolicyNoticeBanner(it) }
                when {
                    state.unsupported -> PolicyParagraph(stringResource(R.string.approval_hook_unsupported))
                    settings == null -> PolicyParagraph(stringResource(R.string.approval_hook_https_required))
                    else -> {
                        PolicyParagraph(stringResource(R.string.approval_hook_warning))
                        val credential = state.credential
                        when {
                            credential != null -> HookCredential(credential, actions.forgetCredential)
                            state.editing -> HookForm(state, settings, actions) { confirmation = HookConfirmation.REPLACE }
                            else -> SavedHook(
                                settings,
                                enabled = !state.busy,
                                onEdit = actions.edit,
                                onRotate = { confirmation = HookConfirmation.ROTATE },
                                onDisable = { confirmation = HookConfirmation.DISABLE },
                            )
                        }
                        HookScope()
                    }
                }
            }
            error != null -> GatewayErrorView(
                context = "load the approval hook",
                error = error,
                onRetry = actions.retry,
                onOpenSettings = actions.openSettings,
                modifier = Modifier.padding(padding),
            )
            else -> LoadingView(
                Modifier.padding(padding),
                style = LoadingStyle.Detail,
                label = stringResource(R.string.approval_hook_loading),
            )
        }
    }
    confirmation?.let { asked ->
        val (title, confirm, body) = when (asked) {
            HookConfirmation.REPLACE ->
                Triple(R.string.approval_hook_replace_title, R.string.approval_hook_replace, R.string.approval_hook_replace_body)
            HookConfirmation.ROTATE ->
                Triple(R.string.approval_hook_rotate_title, R.string.approval_hook_replace, R.string.approval_hook_replace_body)
            HookConfirmation.DISABLE ->
                Triple(R.string.approval_hook_off_title, R.string.approval_hook_turn_off, R.string.approval_hook_off_body)
        }
        PolicyDialog(
            title = stringResource(title),
            confirm = stringResource(confirm),
            destructive = true,
            onConfirm = {
                confirmation = null
                when (asked) {
                    HookConfirmation.REPLACE -> actions.save()
                    HookConfirmation.ROTATE -> actions.rotate()
                    HookConfirmation.DISABLE -> actions.disable()
                }
            },
            onDismiss = { confirmation = null },
        ) { Text(stringResource(body)) }
    }
}

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        PrivacySectionHeading(title)
        content()
    }
}

@Composable
private fun SavedHook(
    settings: ApprovalHookSettings,
    enabled: Boolean,
    onEdit: () -> Unit,
    onRotate: () -> Unit,
    onDisable: () -> Unit,
) {
    var keyShown by rememberSaveable { mutableStateOf(false) }
    val publicKey = settings.publicKey
    Section(stringResource(R.string.approval_hook_saved)) {
        Fact(stringResource(R.string.approval_hook_url), settings.url.orEmpty())
        Fact(
            stringResource(R.string.approval_hook_authentication),
            stringResource(if (publicKey == null) R.string.approval_hook_bearer_only else R.string.approval_hook_bearer_and_key),
        )
        if (publicKey != null) {
            PolicyAction(stringResource(R.string.approval_hook_public_key)) { keyShown = !keyShown }
            if (keyShown) Monospaced(publicKey)
        }
    }
    Column {
        PolicyAction(stringResource(R.string.approval_hook_change), enabled, onClick = onEdit)
        PolicyAction(stringResource(R.string.approval_hook_rotate), enabled, onClick = onRotate)
        PolicyAction(stringResource(R.string.approval_hook_turn_off), enabled, danger = true, onClick = onDisable)
    }
}

@Composable
private fun Fact(label: String, value: String) {
    Column {
        PolicyHint(label)
        SelectionContainer { PolicyParagraph(value) }
    }
}

@Composable
private fun Monospaced(text: String) {
    SelectionContainer {
        Text(
            text,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = OmTheme.colors.textPrimary,
        )
    }
}

@Composable
private fun HookForm(
    state: ApprovalHookUiState,
    settings: ApprovalHookSettings,
    actions: ApprovalHookActions,
    onReplace: () -> Unit,
) {
    val c = OmTheme.colors
    val form = state.form
    val enabled = !state.busy
    Section(stringResource(R.string.approval_hook_url)) {
        OutlinedTextField(
            value = form.url,
            onValueChange = { actions.change(form.url(it)) },
            placeholder = { Text(EXAMPLE_URL) },
            singleLine = true,
            enabled = enabled,
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Uri,
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier.fillMaxWidth(),
        )
        PolicyHint(stringResource(R.string.approval_hook_url_hint))
    }
    Section(stringResource(R.string.approval_hook_authentication)) {
        PolicyChoice(
            listOf(true to R.string.approval_hook_signing_key, false to R.string.approval_hook_bearer_only),
            selected = form.signed,
            enabled = enabled,
        ) { actions.change(form.signed(it)) }
        PolicyHint(
            stringResource(if (form.signed) R.string.approval_hook_signed_hint else R.string.approval_hook_bearer_hint),
        )
    }
    if (form.signed) {
        Section(stringResource(R.string.approval_hook_public_key)) {
            OutlinedTextField(
                value = form.publicKey,
                onValueChange = { actions.change(form.publicKey(it)) },
                minLines = 4,
                enabled = enabled,
                textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, color = c.textPrimary),
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Ascii,
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            PolicyHint(stringResource(R.string.approval_hook_key_hint))
        }
    }
    Row(
        Modifier.toggleable(form.trusted, enabled = enabled, role = Role.Switch) { actions.change(form.copy(trusted = it)) },
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PolicyParagraph(stringResource(R.string.approval_hook_trust), Modifier.weight(1f))
        Switch(
            checked = form.trusted,
            onCheckedChange = null,
            enabled = enabled,
            colors = SwitchDefaults.colors(checkedTrackColor = c.accent),
        )
    }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        MainAction(
            stringResource(if (settings.enabled) R.string.policy_save else R.string.approval_hook_turn_on),
            enabled = state.canSubmit,
            busy = state.busy,
            onClick = if (settings.enabled) onReplace else actions.save,
        )
        if (settings.enabled) {
            PolicyHint(stringResource(R.string.approval_hook_save_hint))
            PolicyAction(stringResource(R.string.access_action_cancel), enabled, onClick = actions.cancel)
        }
    }
}

@Composable
private fun MainAction(label: String, enabled: Boolean = true, busy: Boolean = false, onClick: () -> Unit) {
    val c = OmTheme.colors
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.fillMaxWidth(),
        colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = c.accent, strokeWidth = 2.dp) else Text(label)
    }
}

@Composable
private fun HookCredential(credential: String, onSaved: () -> Unit) {
    val c = OmTheme.colors
    val context = LocalContext.current
    Section(stringResource(R.string.approval_hook_credential_title)) {
        PolicyParagraph(stringResource(R.string.approval_hook_credential_body))
        Row(
            Modifier
                .fillMaxWidth()
                .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
                .padding(start = OmSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f).padding(vertical = OmSpacing.md)) { Monospaced(credential) }
            IconButton(onClick = { context.copySecret(credential) }) {
                Icon(
                    Icons.Outlined.ContentCopy,
                    contentDescription = stringResource(R.string.approval_hook_copy),
                    tint = c.accent,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
        MainAction(stringResource(R.string.approval_hook_credential_done), onClick = onSaved)
    }
}

/** Copies a secret, marked so Android hides it in the clipboard preview. */
private fun Context.copySecret(secret: String) {
    val clip = ClipData.newPlainText("", secret)
    clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
    getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
}

/** What the hook can and cannot decide. */
@Composable
private fun HookScope() {
    val links = LocalUriHandler.current
    Section(stringResource(R.string.approval_hook_scope_title)) {
        PolicyHint(stringResource(R.string.approval_hook_scope_held))
        PolicyHint(stringResource(R.string.approval_hook_scope_yours))
        PolicyHint(stringResource(R.string.approval_hook_scope_both))
        PolicyAction(stringResource(R.string.approval_hook_docs)) { runCatching { links.openUri(APPROVAL_HOOK_DOCS) } }
    }
}
