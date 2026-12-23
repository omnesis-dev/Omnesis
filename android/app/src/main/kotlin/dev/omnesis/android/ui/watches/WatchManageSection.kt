// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchDrift
import dev.omnesis.android.transport.dto.WatchPage

/** What the watch's page hands its management section to do. */
data class WatchManageActions(
    val setPaused: (Boolean) -> Unit = {},
    val restamp: () -> Unit = {},
    val openDelivery: () -> Unit = {},
    val openHistory: () -> Unit = {},
)

/** Pause or resume, what stopped the watch, and the way to its other pages. */
@Composable
internal fun WatchManageSection(page: WatchPage, ui: WatchManageUi, actions: WatchManageActions) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (watchDrifted(page.status, page.stoppedCause, page.note)) {
            WatchDriftCard(page.drift, busy = ui.busy == WatchAction.RESTAMP, enabled = ui.busy == null, onRestamp = actions.restamp)
        }
        if (ui.canPause && watchOwnerPausable(page)) {
            val paused = page.status == "paused"
            WatchActionButton(
                text = stringResource(
                    when (ui.busy) {
                        WatchAction.PAUSE -> R.string.watch_pausing
                        WatchAction.RESUME -> R.string.watch_resuming
                        else -> if (paused) R.string.watch_resume else R.string.watch_pause
                    },
                ),
                icon = if (paused) Icons.Outlined.PlayArrow else Icons.Outlined.Pause,
                busy = ui.busy == WatchAction.PAUSE || ui.busy == WatchAction.RESUME,
                enabled = ui.busy == null,
                onClick = { actions.setPaused(!paused) },
                modifier = Modifier.testTag("watch-pause-resume"),
            )
        }
        ui.result?.takeUnless { it.action.aboutDelivery }?.let { WatchResultLine(resources.watchActionResultLine(it)) }
        Column(Modifier.background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))) {
            page.delivery?.let { delivery ->
                val route = resources.watchRouteSummary(delivery.route, watchAppName(page.externalAgent, page.disclosure))
                WatchLinkRow(
                    stringResource(R.string.watch_delivery), route.label, route.tone.tint(), actions.openDelivery,
                    Modifier.testTag("watch-open-delivery"),
                )
                HorizontalDivider(color = c.borderLight)
            }
            WatchLinkRow(
                stringResource(R.string.watch_instructions_approvals), null, c.textSecondary, actions.openHistory,
                Modifier.testTag("watch-open-history"),
            )
        }
    }
}

@Composable
internal fun WatchCopyTone.tint(): Color = when (this) {
    WatchCopyTone.GOOD -> OmTheme.colors.success
    WatchCopyTone.ATTENTION -> OmTheme.colors.warning
    WatchCopyTone.BAD -> OmTheme.colors.danger
    WatchCopyTone.NEUTRAL -> OmTheme.colors.textSecondary
}

@Composable
internal fun WatchResultLine(line: WatchDeliveryLine?) {
    if (line != null) Text(line.label, style = MaterialTheme.typography.bodySmall, color = line.tone.tint())
}

/** A full-width action that says when it is running. */
@Composable
internal fun WatchActionButton(
    text: String,
    icon: ImageVector,
    busy: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    OutlinedButton(onClick = onClick, enabled = enabled, modifier = modifier.fillMaxWidth()) {
        if (busy) {
            OmSpinner(Modifier.size(16.dp), strokeWidth = 2.dp)
        } else {
            Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp))
        }
        Text(text, Modifier.padding(start = OmSpacing.sm))
    }
}

@Composable
private fun WatchLinkRow(title: String, detail: String?, tint: Color, onClick: () -> Unit, modifier: Modifier) {
    val c = OmTheme.colors
    Row(
        modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 48.dp)
            .padding(horizontal = OmSpacing.md, vertical = OmSpacing.sm),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary, modifier = Modifier.weight(1f))
        if (detail != null) {
            Text(
                detail,
                style = MaterialTheme.typography.labelSmall,
                color = tint,
                textAlign = TextAlign.End,
                modifier = Modifier.weight(1f),
            )
        }
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = c.textMuted)
    }
}

/** Why Omnesis stopped the watch when what it reads changed, and the button that accepts the change. */
@Composable
private fun WatchDriftCard(drift: WatchDrift?, busy: Boolean, enabled: Boolean, onRestamp: () -> Unit) {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxWidth()
            .background(c.warning.copy(alpha = 0.12f), RoundedCornerShape(OmRadius.medium))
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Text(stringResource(R.string.watch_drifted), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        if (!drift?.changedEntries.isNullOrEmpty()) {
            Text(stringResource(R.string.watch_drift_changed), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            drift?.changedEntries.orEmpty().map { "• $it" }.forEach {
                Text(it, style = MaterialTheme.typography.bodySmall, color = c.textPrimary)
            }
        }
        drift?.diagnostics.orEmpty().forEach {
            Text(it, style = MaterialTheme.typography.bodySmall, color = c.danger)
        }
        Button(onClick = onRestamp, enabled = enabled, modifier = Modifier.fillMaxWidth().testTag("watch-restamp")) {
            if (busy) OmSpinner(Modifier.padding(end = OmSpacing.sm).size(16.dp), strokeWidth = 2.dp)
            Text(stringResource(if (drift?.needsReview == true) R.string.watch_accept_resume else R.string.watch_restamp))
        }
    }
}

/** What ends a watch, away from what manages it: remove it, or delete its record once it is over. */
@Composable
internal fun WatchPageMenu(canPurge: Boolean, enabled: Boolean, onRemove: () -> Unit, onPurge: () -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    var confirming by rememberSaveable { mutableStateOf<WatchAction?>(null) }
    IconButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.testTag("watch-menu")) {
        Icon(Icons.Outlined.MoreVert, contentDescription = stringResource(R.string.watch_more_actions))
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            if (canPurge) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.watch_purge), color = OmTheme.colors.danger) },
                    onClick = { open = false; confirming = WatchAction.PURGE },
                )
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.watch_remove), color = OmTheme.colors.danger) },
                onClick = { open = false; confirming = WatchAction.REMOVE },
            )
        }
    }
    when (confirming) {
        WatchAction.REMOVE -> WatchConfirmDialog(
            title = stringResource(R.string.watch_remove_title),
            message = stringResource(R.string.watch_remove_message),
            confirm = stringResource(R.string.watch_remove),
            onConfirm = { confirming = null; onRemove() },
            onDismiss = { confirming = null },
        )
        WatchAction.PURGE -> WatchConfirmDialog(
            title = stringResource(R.string.watch_purge_title),
            message = stringResource(R.string.watch_purge_message),
            confirm = stringResource(R.string.watch_delete),
            onConfirm = { confirming = null; onPurge() },
            onDismiss = { confirming = null },
        )
        else -> Unit
    }
}

@Composable
internal fun WatchConfirmDialog(
    title: String,
    message: String,
    confirm: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(message) },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(confirm, color = OmTheme.colors.danger, fontWeight = FontWeight.SemiBold) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.watch_cancel)) } },
    )
}
