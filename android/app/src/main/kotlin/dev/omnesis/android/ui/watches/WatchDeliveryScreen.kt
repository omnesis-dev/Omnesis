// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.res.Resources
import android.os.PersistableBundle
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.CallSplit
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchAskConnection
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.RowGroupScope
import dev.omnesis.android.ui.common.TimeFormat

data class WatchDeliveryActions(
    val testRoute: () -> Unit = {},
    val editHook: () -> Unit = {},
    val testHook: () -> Unit = {},
    val rotateHook: () -> Unit = {},
    val removeHook: () -> Unit = {},
    val forgetSecret: () -> Unit = {},
)

/**
 * Where a connected app's watch sends its firings, a test of it, and the way to send them elsewhere:
 * a webhook or a Claude task of the watch's own.
 */
@Composable
internal fun WatchDeliveryContent(
    page: WatchPage,
    ui: WatchManageUi,
    actions: WatchDeliveryActions = WatchDeliveryActions(),
    modifier: Modifier = Modifier,
) {
    val resources = LocalContext.current.resources
    var confirming by rememberSaveable { mutableStateOf<WatchAction?>(null) }
    // One its owner has not confirmed receives nothing yet, so the route is still what counts.
    val hook = ui.hook?.hook?.takeUnless { it.awaitingOwner }
    val waiting = ui.hook?.hook?.takeIf { it.awaitingOwner }
    GroupedPage(modifier) {
        ui.secret?.let { WatchHookSecretGroup(it, actions.forgetSecret) }
        WhereFiringsGo(page, ui, hook, actions)
        waiting?.let { RowGroup(header = stringResource(R.string.watch_hook_awaiting_chip)) { row { WatchHookFacts(it, ui.hook?.askConnections.orEmpty()) } } }
        if (hook?.format == "signed" && ui.canEditHook) {
            val replace = stringResource(R.string.watch_hook_new_secret)
            RowGroup(
                header = stringResource(R.string.watch_secret_title),
                footer = if (hook.previousSecretSigning) stringResource(R.string.watch_hook_fact_previous_secret) else null,
            ) {
                action(
                    replace,
                    icon = Icons.Outlined.Key,
                    enabled = ui.busy == null,
                    running = ui.busy == WatchAction.ROTATE_HOOK,
                    modifier = Modifier.testTag("watch-hook-rotate"),
                ) { confirming = WatchAction.ROTATE_HOOK }
                resultOf(ui, WatchAction.ROTATE_HOOK, resources)
            }
        }
        if (ui.hook?.hook != null) {
            val remove = stringResource(R.string.watch_hook_remove)
            RowGroup {
                action(
                    remove,
                    danger = true,
                    enabled = ui.busy == null,
                    running = ui.busy == WatchAction.REMOVE_HOOK,
                    modifier = Modifier.testTag("watch-hook-remove"),
                ) { confirming = WatchAction.REMOVE_HOOK }
                resultOf(ui, WatchAction.REMOVE_HOOK, resources)
            }
        }
    }
    when (confirming) {
        WatchAction.REMOVE_HOOK -> WatchConfirmDialog(
            title = stringResource(R.string.watch_hook_remove_title),
            message = resources.watchHookRemovalText(ui.hook?.hook),
            confirm = stringResource(R.string.watch_hook_remove),
            onConfirm = { confirming = null; actions.removeHook() },
            onDismiss = { confirming = null },
        )
        WatchAction.ROTATE_HOOK -> WatchConfirmDialog(
            title = stringResource(R.string.watch_secret_replace_title),
            message = stringResource(R.string.watch_secret_replace_message),
            confirm = stringResource(R.string.watch_secret_replace),
            onConfirm = { confirming = null; actions.rotateHook() },
            onDismiss = { confirming = null },
            destructive = false,
        )
        else -> Unit
    }
}

/** How an action went, under the row that ran it. */
private fun RowGroupScope.resultOf(ui: WatchManageUi, action: WatchAction, resources: Resources) {
    ui.result?.takeIf { it.action == action }
        ?.let { resources.watchActionResultLine(it) }
        ?.let { outcome(it.label, failed = it.tone == WatchCopyTone.BAD) }
}

/** The destination now, in a few words and one sentence, then a test of it and the way to change it. */
@Composable
private fun WhereFiringsGo(page: WatchPage, ui: WatchManageUi, hook: WatchHook?, actions: WatchDeliveryActions) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val app = watchAppName(page.externalAgent, page.disclosure) ?: stringResource(R.string.watch_the_app)
    val route = page.delivery?.route
    val summary = resources.watchRouteSummary(route, app)
    val test = stringResource(R.string.watch_send_test)
    val change = stringResource(if (hook?.suspended == true) R.string.watch_hook_resume_or_change else R.string.watch_hook_change)
    val hookFailure = ui.hookError?.let { resources.watchFailureText(it, stringResource(R.string.watch_failed_hook_load)) }
    val outdated = ui.hook != null && ui.hook.hook == null && !ui.canEditHook
    RowGroup(
        header = stringResource(R.string.watch_where_firings_go),
        footer = listOfNotNull(
            stringResource(R.string.watch_learns),
            if (outdated) stringResource(R.string.watch_hook_old_gateway) else null,
        ).joinToString(" "),
    ) {
        row {
            GroupedContent {
                Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
                    Text(
                        summary.label,
                        style = MaterialTheme.typography.titleMedium,
                        color = if (summary.tone == WatchCopyTone.ATTENTION || summary.tone == WatchCopyTone.BAD) summary.tone.tint() else c.textPrimary,
                    )
                    Text(resources.watchRouteText(route), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
                    page.delivery?.lastConnectedAt?.takeIf { route?.kind == "stream" && !route.open }?.let {
                        Text(
                            stringResource(R.string.watch_last_connected, TimeFormat.dateTime(it)),
                            style = MaterialTheme.typography.bodySmall,
                            color = c.textSecondary,
                        )
                    }
                }
            }
        }
        hook?.let { row { WatchHookFacts(it, ui.hook?.askConnections.orEmpty()) } }
        val testing = when {
            hook != null && ui.canEditHook -> WatchAction.TEST_HOOK
            hook == null && route?.testable == true -> WatchAction.TEST_ROUTE
            else -> null
        }
        if (testing != null) {
            action(
                test,
                icon = Icons.AutoMirrored.Outlined.Send,
                enabled = ui.busy == null,
                running = ui.busy == testing,
                modifier = Modifier.testTag("watch-send-test"),
                onClick = if (testing == WatchAction.TEST_HOOK) actions.testHook else actions.testRoute,
            )
            resultOf(ui, testing, resources)
        }
        if (hookFailure != null) {
            outcome(hookFailure, failed = true)
        } else if (ui.hook != null && ui.canEditHook && ui.hook.hook?.awaitingOwner != true) {
            action(
                change,
                icon = Icons.AutoMirrored.Outlined.CallSplit,
                enabled = ui.busy == null,
                running = ui.busy == WatchAction.SAVE_HOOK,
                modifier = Modifier.testTag("watch-hook-change"),
                onClick = actions.editHook,
            )
        }
    }
}

/** The hook itself: what kind it is, where it points, and how it is doing. */
@Composable
private fun WatchHookFacts(hook: WatchHook, askConnections: List<WatchAskConnection>) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val task = hook.format == "claude_task"
    GroupedContent {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            Text(
                stringResource(if (task) R.string.watch_hook_claude_chip else R.string.watch_destination_signed),
                style = MaterialTheme.typography.bodyLarge,
                color = c.textPrimary,
            )
            SelectionContainer {
                Text((if (task) hook.triggerId else hook.url) ?: hook.host.orEmpty(), style = monospace(), color = c.textSecondary)
            }
            val asks = stringResource(R.string.watch_hook_asks_through, resources.watchAskConnectionName(hook, askConnections))
            (resources.watchHookFacts(hook) + listOfNotNull(asks.takeIf { task && !hook.awaitingOwner })).forEach {
                Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            }
            hook.lastError?.let {
                Text(stringResource(R.string.watch_hook_fact_last_error, it), style = MaterialTheme.typography.bodySmall, color = c.danger)
            }
        }
    }
}

/** A signing secret, answered once. It leaves the page only once copied, or once the owner says they do not need it. */
@Composable
private fun WatchHookSecretGroup(secret: String, onDone: () -> Unit) {
    val c = OmTheme.colors
    val context = LocalContext.current
    var copied by remember(secret) { mutableStateOf(false) }
    var closing by rememberSaveable { mutableStateOf(false) }
    val done = stringResource(R.string.watch_done)
    RowGroup {
        row {
            GroupedContent {
                Text(stringResource(R.string.watch_secret_save), style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
                Text(stringResource(R.string.watch_secret_message), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
                SelectionContainer { Text(secret, style = monospace(), color = c.textPrimary, modifier = Modifier.padding(vertical = OmSpacing.xs)) }
                Button(onClick = { copySecret(context, secret); copied = true }, modifier = Modifier.fillMaxWidth().testTag("watch-secret-copy")) {
                    Icon(if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp))
                    Text(stringResource(if (copied) R.string.watch_copied else R.string.watch_secret_copy), Modifier.padding(start = OmSpacing.sm))
                }
            }
        }
        action(done, modifier = Modifier.testTag("watch-secret-done")) { if (copied) onDone() else closing = true }
    }
    if (closing) {
        WatchConfirmDialog(
            title = stringResource(R.string.watch_secret_close_title),
            message = stringResource(R.string.watch_secret_close_message),
            confirm = stringResource(R.string.access_action_close),
            onConfirm = { closing = false; onDone() },
            onDismiss = { closing = false },
        )
    }
}

/** Marked sensitive, so the system keeps it out of the clipboard's preview. */
private fun copySecret(context: Context, secret: String) {
    val clip = ClipData.newPlainText("", secret)
    clip.description.extras = PersistableBundle().apply { putBoolean(SENSITIVE_CLIP, true) }
    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(clip)
}

/** `ClipDescription.EXTRA_IS_SENSITIVE`, which older systems ignore under the same name. */
private const val SENSITIVE_CLIP = "android.content.extra.IS_SENSITIVE"
