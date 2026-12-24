// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.DriveFileRenameOutline
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.GatewayErrorView

/** What the policy screen can ask for. */
internal class PrivacyPolicyActions(
    val back: () -> Unit = {},
    val retry: () -> Unit = {},
    val openSettings: () -> Unit = {},
    val edit: () -> Unit = {},
    val write: (String) -> Unit = {},
    val discard: () -> Unit = {},
    val review: () -> Unit = {},
    val retryAccess: () -> Unit = {},
    val save: () -> Unit = {},
    val openHistory: () -> Unit = {},
    val loadVersions: (older: Boolean) -> Unit = {},
    val openVersion: (Int) -> Unit = {},
    val loadVersion: (Int) -> Unit = {},
    val restore: () -> Unit = {},
    val rename: (String) -> Unit = {},
    val duplicate: (String) -> Unit = {},
    val askToDelete: () -> Unit = {},
    val delete: () -> Unit = {},
    val dismissDeletion: () -> Unit = {},
)

/**
 * One policy: its text, and everything the owner can do with it. Reached from the Policies list
 * under Settings and from an exchange that was reviewed under it, so its leading action goes back
 * to wherever that was.
 */
@Composable
fun PrivacyPolicyScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    vm: PrivacyPolicyViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(vm) {
        vm.load()
        onPauseOrDispose { }
    }
    LaunchedEffect(state.deleted) { if (state.deleted) onBack() }
    BackHandler(enabled = state.page != PrivacyPolicyPage.READ) { vm.back() }
    val actions = remember(vm, onBack, onOpenSettings) {
        PrivacyPolicyActions(
            back = { if (!vm.back()) onBack() },
            retry = vm::load,
            openSettings = onOpenSettings,
            edit = vm::edit,
            write = vm::write,
            discard = vm::discardDraft,
            review = vm::review,
            retryAccess = vm::loadAccess,
            save = vm::save,
            openHistory = vm::openHistory,
            loadVersions = vm::loadVersions,
            openVersion = vm::openVersion,
            loadVersion = vm::loadVersion,
            restore = vm::restore,
            rename = vm::rename,
            duplicate = vm::duplicate,
            askToDelete = vm::askToDelete,
            delete = vm::delete,
            dismissDeletion = vm::dismissDeletion,
        )
    }
    PrivacyPolicyContent(state, actions)
}

@Composable
internal fun PrivacyPolicyContent(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions) {
    when (state.page) {
        PrivacyPolicyPage.READ -> PrivacyPolicyReader(state, actions)
        PrivacyPolicyPage.EDIT -> PrivacyPolicyEditor(state, actions)
        PrivacyPolicyPage.REVIEW -> PrivacyPolicyReview(state, actions)
        PrivacyPolicyPage.HISTORY -> PrivacyPolicyHistory(state, actions)
        PrivacyPolicyPage.VERSION -> PrivacyPolicyVersionPage(state, actions)
    }
}

/** What to call a policy on screen: its name, or what it is. */
@Composable
private fun PrivacyPolicyUiState.displayName(): String = familyName ?: stringResource(R.string.policy_title)

private enum class NamePrompt { RENAME, DUPLICATE }

@Composable
private fun PrivacyPolicyReader(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions) {
    var prompt by rememberSaveable { mutableStateOf<NamePrompt?>(null) }
    val editable = state.editability == PrivacyPolicyEditability.ALLOWED
    PolicyScaffold(
        title = state.displayName(),
        onBack = actions.back,
        actions = {
            if (state.policy != null) {
                if (editable) {
                    PolicyBarAction(stringResource(R.string.policy_edit_action), enabled = !state.busy, busy = state.busy, onClick = actions.edit)
                }
                PolicyMenu(
                    enabled = !state.busy,
                    editable = editable,
                    onHistory = actions.openHistory,
                    onRename = { prompt = NamePrompt.RENAME },
                    onDuplicate = { prompt = NamePrompt.DUPLICATE },
                    onDelete = actions.askToDelete,
                )
            }
        },
    ) { padding ->
        when {
            state.policy != null -> PrivacyPolicyPane(state, actions, Modifier.padding(padding))
            state.error != null -> GatewayErrorView(
                context = "load the privacy policy",
                error = state.error,
                onRetry = actions.retry,
                onOpenSettings = actions.openSettings,
                modifier = Modifier.padding(padding),
            )
            else -> LoadingView(Modifier.padding(padding), style = LoadingStyle.Detail)
        }
    }
    prompt?.let { asked ->
        val close = { prompt = null }
        when (asked) {
            NamePrompt.RENAME -> PolicyNameDialog(
                title = stringResource(R.string.policy_rename_title),
                note = stringResource(R.string.policy_rename_note),
                confirm = stringResource(R.string.policy_rename),
                initial = state.familyName.orEmpty(),
                onConfirm = { close(); actions.rename(it) },
                onDismiss = close,
            )
            NamePrompt.DUPLICATE -> PolicyNameDialog(
                title = stringResource(R.string.policy_duplicate_title),
                note = stringResource(R.string.policy_duplicate_note),
                confirm = stringResource(R.string.policy_duplicate),
                initial = stringResource(R.string.policy_copy_name, state.displayName()),
                onConfirm = { close(); actions.duplicate(it) },
                onDismiss = close,
            )
        }
    }
    when (val deletion = state.deletion) {
        null -> Unit
        PolicyDeletionPrompt.Confirm -> PolicyDialog(
            title = stringResource(R.string.policy_delete_title, state.displayName()),
            confirm = stringResource(R.string.policy_delete_confirm),
            destructive = true,
            onConfirm = actions.delete,
            onDismiss = actions.dismissDeletion,
        ) { Text(stringResource(R.string.policy_delete_body)) }
        is PolicyDeletionPrompt.Blocked -> PolicyDialog(
            title = stringResource(R.string.policy_delete_blocked_title),
            confirm = stringResource(R.string.access_action_ok),
            cancel = null,
            onConfirm = actions.dismissDeletion,
            onDismiss = actions.dismissDeletion,
        ) { Text(deletion.reason.text()) }
    }
}

@Composable
private fun PolicyMenu(
    enabled: Boolean,
    editable: Boolean,
    onHistory: () -> Unit,
    onRename: () -> Unit,
    onDuplicate: () -> Unit,
    onDelete: () -> Unit,
) {
    val c = OmTheme.colors
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, enabled = enabled) {
            Icon(
                Icons.Outlined.MoreVert,
                contentDescription = stringResource(R.string.policy_more_actions),
                tint = if (enabled) c.accent else c.textMuted,
            )
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            @Composable
            fun Entry(label: Int, icon: ImageVector, danger: Boolean = false, onClick: () -> Unit) {
                val tint = if (danger) c.danger else c.textPrimary
                DropdownMenuItem(
                    text = { Text(stringResource(label), color = tint) },
                    leadingIcon = { Icon(icon, contentDescription = null, tint = tint) },
                    onClick = { open = false; onClick() },
                )
            }
            Entry(R.string.policy_history, Icons.Outlined.History, onClick = onHistory)
            if (editable) {
                Entry(R.string.policy_rename, Icons.Outlined.DriveFileRenameOutline, onClick = onRename)
                Entry(R.string.policy_duplicate, Icons.Outlined.ContentCopy, onClick = onDuplicate)
                Entry(R.string.access_action_delete, Icons.Outlined.DeleteOutline, danger = true, onClick = onDelete)
            }
        }
    }
}

@Composable
private fun PolicyNameDialog(
    title: String,
    note: String,
    confirm: String,
    initial: String,
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var name by rememberSaveable { mutableStateOf(initial) }
    PolicyDialog(
        title = title,
        confirm = confirm,
        confirmEnabled = PrivacyPolicyLimits.acceptsName(name),
        onConfirm = { onConfirm(name) },
        onDismiss = onDismiss,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text(stringResource(R.string.policy_name)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(note)
        }
    }
}

/** The policy as it is saved, under anything the owner should know first. */
@Composable
private fun PrivacyPolicyPane(state: PrivacyPolicyUiState, actions: PrivacyPolicyActions, modifier: Modifier = Modifier) {
    LazyColumn(
        modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        state.error?.let { error ->
            item("stale") { PrivacyBanner(privacyErrorMessage(error), PrivacyBannerKind.ERROR) }
        }
        state.notice?.let { notice -> item("notice") { PolicyNoticeBanner(notice) } }
        when {
            state.editability == PrivacyPolicyEditability.NEEDS_UPDATE ->
                item("needs-update") { PolicyHint(stringResource(R.string.policy_needs_update)) }
            state.draft != null -> item("draft") {
                PrivacyBanner(
                    stringResource(R.string.policy_draft_waiting),
                    PrivacyBannerKind.WARNING,
                    action = { PrivacyTextLink(stringResource(R.string.policy_continue_editing), actions.edit) },
                )
            }
        }
        item("policy") { PrivacyPolicyText(state.policy?.policy.orEmpty()) }
    }
}

@Composable
internal fun PolicyNoticeBanner(notice: PolicyNotice) {
    PrivacyBanner(
        notice.message.text(),
        if (notice.failed) PrivacyBannerKind.ERROR else PrivacyBannerKind.SUCCESS,
    )
}

/** One policy text, rendered. */
@Composable
internal fun PrivacyPolicyText(text: String) {
    val c = OmTheme.colors
    MarkdownText(
        markdown = text,
        modifier = Modifier
            .fillMaxWidth()
            .background(c.bgSecondary, RoundedCornerShape(OmRadius.large))
            .padding(OmSpacing.md),
        style = MaterialTheme.typography.bodyMedium,
        color = c.textSecondary,
    )
}
