// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ListAlt
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchDrift
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.TimeFormat

/** What the watch's page hands its management section to do. */
data class WatchManageActions(
    val setPaused: (Boolean) -> Unit = {},
    val restamp: () -> Unit = {},
    val openDelivery: () -> Unit = {},
    val openHistory: () -> Unit = {},
)

/** What the watch is for, how it is doing, and the switch that pauses it. */
@Composable
internal fun WatchPageHeader(
    watch: WatchRecordDto?,
    page: WatchPage?,
    /** The watch tells an app, so where its firings go is said beside what it was approved to send. */
    disclosed: Boolean,
    awaitsApproval: Boolean,
    ui: WatchManageUi,
    onSetPaused: (Boolean) -> Unit,
) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val words = resources.watchPageTitle(watch, page)
    val status = page?.status ?: watch?.status.orEmpty()
    val stop = page?.let { watchStop(it.status, it.stoppedCause, it.note) }
        ?: watch?.let { watchStop(it.status, it.stoppedCause, it.note) }
    PageHeader(words.title, detail = words.request) {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    when {
                        awaitsApproval -> StatusLine(stringResource(R.string.watch_status_needs_approval), c.warning)
                        else -> StatusLine(
                            page?.let { resources.watchPausedByLabel(it) } ?: resources.watchStatusWord(status),
                            when (status) {
                                "active" -> c.success
                                "paused" -> c.warning
                                else -> c.textSecondary
                            },
                        )
                    }
                }
                if (ui.canPause && page != null && watchOwnerPausable(page)) {
                    PauseButton(paused = page.status == "paused", ui = ui, onSetPaused = onSetPaused)
                }
            }
            ui.result?.takeUnless { it.action.aboutDelivery || it.action == WatchAction.RESTAMP }
                ?.let { resources.watchActionResultLine(it) }
                ?.let { GroupedOutcome(it.label, failed = it.tone == WatchCopyTone.BAD) }
            val added = page?.addedAt?.let { stringResource(R.string.watch_added, TimeFormat.day(it)) }
            listOfNotNull(
                // An update that needs the owner's OK has a group of its own.
                resources.watchStopSentence(stop).takeUnless { stop == WatchStop.Drifted && page != null },
                if (status == "active") resources.watchVerdictWords(watch?.verdict) else null,
                if (disclosed) null else watch?.let { resources.watchDeliverySentence(it) },
                listOfNotNull(watch?.let { resources.watchAskedBy(it) }, added).joinToString(" · ").ifEmpty { null },
            ).forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
        }
    }
}

@Composable
private fun PauseButton(paused: Boolean, ui: WatchManageUi, onSetPaused: (Boolean) -> Unit) {
    val busy = ui.busy == WatchAction.PAUSE || ui.busy == WatchAction.RESUME
    TextButton(onClick = { onSetPaused(!paused) }, enabled = ui.busy == null, modifier = Modifier.heightIn(min = 48.dp).testTag("watch-pause-resume")) {
        if (busy) {
            OmSpinner(Modifier.size(16.dp), strokeWidth = 2.dp)
        } else {
            Icon(if (paused) Icons.Outlined.PlayArrow else Icons.Outlined.Pause, contentDescription = null, modifier = Modifier.size(18.dp))
        }
        Text(
            stringResource(
                when (ui.busy) {
                    WatchAction.PAUSE -> R.string.watch_pausing
                    WatchAction.RESUME -> R.string.watch_resuming
                    else -> if (paused) R.string.watch_resume else R.string.watch_pause
                },
            ),
            Modifier.padding(start = OmSpacing.sm),
        )
    }
}

/** The way to the watch's other pages, and what it tells the app it wakes. */
@Composable
internal fun WatchManageSection(page: WatchPage?, disclosure: WatchDisclosureDto?, actions: WatchManageActions, onAudit: (() -> Unit)?) {
    val resources = LocalContext.current.resources
    val delivery = stringResource(R.string.watch_delivery)
    val history = stringResource(R.string.watch_instructions_approvals)
    val activity = stringResource(R.string.watch_activity)
    val activityDetail = stringResource(R.string.watch_activity_detail)
    val learns = stringResource(R.string.watch_learns)
    val app = watchAppName(page?.externalAgent, disclosure ?: page?.disclosure)
    val footer = disclosure?.let {
        // With its own page to open, what the app is asked to do is said there; without one it is said here.
        val wakes = if (page == null) resources.watchDisclosureWakeSentence(it) else stringResource(R.string.watch_wakes_sentence, app ?: stringResource(R.string.watch_an_agent))
        "$wakes $learns"
    }
    RowGroup(footer = footer) {
        page?.delivery?.let {
            link(
                delivery,
                resources.watchRouteSummary(it.route, app).label,
                Icons.AutoMirrored.Outlined.Send,
                modifier = Modifier.testTag("watch-open-delivery"),
                onClick = actions.openDelivery,
            )
        }
        if (page != null) {
            link(
                history,
                (disclosure ?: page.disclosure)?.instruction?.trim()?.takeIf { it.isNotEmpty() },
                Icons.AutoMirrored.Outlined.ListAlt,
                modifier = Modifier.testTag("watch-open-history"),
                onClick = actions.openHistory,
            )
        }
        onAudit?.let { link(activity, activityDetail, Icons.Outlined.History, modifier = Modifier.testTag("watch-open-audit"), onClick = it) }
    }
}

@Composable
internal fun WatchCopyTone.tint(): Color = when (this) {
    WatchCopyTone.GOOD -> OmTheme.colors.success
    WatchCopyTone.ATTENTION -> OmTheme.colors.warning
    WatchCopyTone.BAD -> OmTheme.colors.danger
    WatchCopyTone.NEUTRAL -> OmTheme.colors.textSecondary
}

/** An update changed what the watch reads, so it waits for the owner's OK. [drift] is null when the gateway does not say what changed. */
@Composable
internal fun WatchDriftCard(drift: WatchDrift?, ui: WatchManageUi, onRestamp: () -> Unit) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val changed = stringResource(R.string.watch_drift_changed)
    val changes = drift?.changedEntries.orEmpty() + drift?.diagnostics.orEmpty()
    var open by rememberSaveable { mutableStateOf(false) }
    RowGroup {
        row {
            GroupedContent {
                Text(stringResource(R.string.watch_drifted), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
                ui.result?.takeIf { it.action == WatchAction.RESTAMP }
                    ?.let { resources.watchActionResultLine(it) }
                    ?.let { GroupedOutcome(it.label, failed = it.tone == WatchCopyTone.BAD) }
                Button(onClick = onRestamp, enabled = ui.busy == null, modifier = Modifier.fillMaxWidth().testTag("watch-restamp")) {
                    if (ui.busy == WatchAction.RESTAMP) OmSpinner(Modifier.padding(end = OmSpacing.sm).size(16.dp), strokeWidth = 2.dp)
                    Text(stringResource(R.string.watch_resume))
                }
            }
        }
        if (changes.isNotEmpty()) {
            details(changed, open, icon = null) { open = !open }
            if (open) {
                row { GroupedContent { changes.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) } } }
            }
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
    /** Red only when confirming takes something away. */
    destructive: Boolean = true,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(message) },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(confirm, color = if (destructive) OmTheme.colors.danger else OmTheme.colors.accent, fontWeight = FontWeight.SemiBold) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.watch_cancel)) } },
    )
}
