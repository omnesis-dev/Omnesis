// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.CallSplit
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontWeight
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchAskConnection
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchPage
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
 * Where a connected app's watch sends its firings, a test of that route, and the watch's own hook:
 * a webhook or a Claude task that takes the firings before any other route.
 */
@Composable
internal fun WatchDeliveryContent(
    page: WatchPage,
    ui: WatchManageUi,
    actions: WatchDeliveryActions = WatchDeliveryActions(),
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val app = watchAppName(page.externalAgent, page.disclosure) ?: stringResource(R.string.watch_the_app)
    val route = page.delivery?.route
    Column(
        modifier.fillMaxSize().background(c.bgPrimary).verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        ui.secret?.let { WatchHookSecretCard(it, actions.forgetSecret) }
        SectionHeading(stringResource(R.string.watch_goes_to).uppercase())
        val summary = resources.watchRouteSummary(route, app)
        Text(
            summary.label,
            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
            color = summary.tone.tint(),
        )
        Text(resources.watchRouteText(route), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        page.delivery?.lastConnectedAt?.takeIf { route?.kind == "stream" && !route.open }?.let {
            Text(
                stringResource(R.string.watch_last_connected, TimeFormat.dateTime(it)),
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
            )
        }
        if (route?.testable == true) {
            WatchActionButton(
                stringResource(R.string.watch_send_test), Icons.AutoMirrored.Outlined.Send,
                busy = ui.busy == WatchAction.TEST_ROUTE, enabled = ui.busy == null, onClick = actions.testRoute,
            )
        }
        ui.result?.takeIf { it.action.aboutDelivery }?.let { WatchResultLine(resources.watchActionResultLine(it)) }
        WatchHookSection(ui, actions)
        SectionHeading(stringResource(R.string.watch_learns_title).uppercase())
        Text(
            stringResource(R.string.watch_learns, app),
            style = MaterialTheme.typography.bodyMedium,
            color = c.textSecondary,
        )
    }
}

@Composable
private fun WatchHookSection(ui: WatchManageUi, actions: WatchDeliveryActions) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    if (ui.hookError != null) {
        WatchResultLine(
            WatchDeliveryLine(
                resources.watchFailureText(ui.hookError, stringResource(R.string.watch_failed_hook_load)),
                WatchCopyTone.BAD,
            ),
        )
        return
    }
    val answer = ui.hook ?: return
    val hook = answer.hook
    var confirmingRemoval by rememberSaveable { mutableStateOf(false) }
    val enabled = ui.busy == null
    SectionHeading(stringResource(R.string.watch_where_firings_go).uppercase())
    if (hook != null) WatchHookFacts(hook, answer.askConnections)
    if (hook != null && !hook.awaitingOwner && ui.canEditHook) {
        WatchActionButton(
            stringResource(R.string.watch_send_test), Icons.AutoMirrored.Outlined.Send,
            busy = ui.busy == WatchAction.TEST_HOOK, enabled = enabled, onClick = actions.testHook,
            modifier = Modifier.testTag("watch-hook-test"),
        )
        if (hook.format == "signed") {
            WatchActionButton(
                stringResource(R.string.watch_hook_new_secret), Icons.Outlined.Key,
                busy = ui.busy == WatchAction.ROTATE_HOOK, enabled = enabled, onClick = actions.rotateHook,
            )
        }
    }
    if (ui.canEditHook && hook?.awaitingOwner != true) {
        WatchActionButton(
            stringResource(if (hook?.suspended == true) R.string.watch_hook_resume_or_change else R.string.watch_hook_change),
            Icons.AutoMirrored.Outlined.CallSplit,
            busy = ui.busy == WatchAction.SAVE_HOOK, enabled = enabled, onClick = actions.editHook,
            modifier = Modifier.testTag("watch-hook-change"),
        )
    } else if (hook == null) {
        Text(
            stringResource(R.string.watch_hook_old_gateway),
            style = MaterialTheme.typography.bodySmall,
            color = c.textSecondary,
        )
    }
    if (hook != null) {
        TextButton(onClick = { confirmingRemoval = true }, enabled = enabled, modifier = Modifier.testTag("watch-hook-remove")) {
            Text(stringResource(R.string.watch_hook_remove), color = c.danger)
        }
    }
    if (confirmingRemoval) {
        WatchConfirmDialog(
            title = stringResource(R.string.watch_hook_remove_title),
            message = resources.watchHookRemovalText(hook),
            confirm = stringResource(R.string.watch_hook_remove),
            onConfirm = { confirmingRemoval = false; actions.removeHook() },
            onDismiss = { confirmingRemoval = false },
        )
    }
}

/** The hook itself: where it points, what kind it is, and how it is doing. */
@Composable
private fun WatchHookFacts(hook: WatchHook, askConnections: List<WatchAskConnection>) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val task = hook.format == "claude_task"
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        SelectionContainer {
            Text((if (task) hook.triggerId else hook.url) ?: hook.host.orEmpty(), style = monospace(), color = c.textPrimary)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            WatchIndicator(stringResource(if (task) R.string.watch_hook_claude_chip else R.string.watch_destination_signed))
            if (hook.suspended) WatchChip(stringResource(R.string.watch_hook_suspended_chip), c.warning)
            if (hook.awaitingOwner) WatchChip(stringResource(R.string.watch_hook_awaiting_chip), c.warning)
        }
        val asks = stringResource(R.string.watch_hook_asks_through, resources.watchAskConnectionName(hook, askConnections))
        (resources.watchHookFacts(hook) + listOfNotNull(asks.takeIf { task && !hook.awaitingOwner })).forEach {
            Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        }
    }
}

/** A signing secret, answered once: copy it before closing. */
@Composable
private fun WatchHookSecretCard(secret: String, onDone: () -> Unit) {
    val c = OmTheme.colors
    val context = LocalContext.current
    var copied by remember(secret) { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().background(c.bgSecondary, RoundedCornerShape(OmRadius.medium)).padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Text(stringResource(R.string.watch_secret_title), style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
        Text(stringResource(R.string.watch_secret_message), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        SelectionContainer { Text(secret, style = monospace(), color = c.textPrimary) }
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            OutlinedButton(onClick = { copySecret(context, secret); copied = true }) {
                Text(stringResource(if (copied) R.string.watch_copied else R.string.watch_copy))
            }
            Button(onClick = onDone) { Text(stringResource(R.string.watch_done)) }
        }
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
