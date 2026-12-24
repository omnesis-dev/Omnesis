// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.PermissionHealthEntry
import dev.omnesis.android.transport.PermissionRepairAction

/**
 * One row for every permission that a source needs and does not have, and under it, once opened, what each one costs.
 * Labels and repairs come from the sources' own reporters. For a [GroupedSection].
 */
@Composable
internal fun PermissionHealthBanner(
    entries: List<PermissionHealthEntry>,
    labelForSourceId: (String) -> String,
    initiallyOpen: Boolean = false,
    onRepair: (String, String) -> Unit,
) {
    val actionable = entries.flatMap { entry -> entry.actionable.map { entry.sourceId to it } }
    if (actionable.isEmpty()) return
    val c = OmTheme.colors
    DisclosureRow(
        stringResource(R.string.settings_notice_permissions, actionable.size.toString()),
        icon = Icons.Outlined.WarningAmber,
        iconColor = c.warning,
        initiallyOpen = initiallyOpen,
    ) {
        actionable.forEach { (sourceId, capability) ->
            val repairable = capability.repairAction != PermissionRepairAction.NONE
            GroupedRow(
                "${labelForSourceId(sourceId)} · ${capability.label}",
                listOfNotNull(capability.impact, capability.remediation).joinToString(" ").ifEmpty { null },
                titleColor = if (repairable) c.accent else c.textPrimary,
                onClick = if (repairable) ({ onRepair(sourceId, capability.id) }) else null,
            )
        }
    }
}

/** Bounded app-wide summary; the complete, per-capability list lives in Settings. */
@Composable
fun GlobalHealthWarningBanner(
    notificationNeedsAttention: Boolean,
    permissionIssueCount: Int,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
    /** Dismisses the notification part for this disabled epoch; null hides the cross. */
    onDismissNotification: (() -> Unit)? = null,
) {
    if (!notificationNeedsAttention && permissionIssueCount == 0) return
    OmnesisCard(
        modifier = modifier.fillMaxWidth().clickable(onClick = onOpenSettings),
        padding = OmSpacing.md,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Icon(Icons.Outlined.WarningAmber, null, tint = OmTheme.colors.warning)
            Column(Modifier.weight(1f)) {
                Text("Omnesis needs attention", fontWeight = FontWeight.SemiBold, color = OmTheme.colors.textPrimary)
                val detail = when {
                    notificationNeedsAttention && permissionIssueCount > 0 ->
                        "Notifications and $permissionIssueCount data permission ${if (permissionIssueCount == 1) "issue" else "issues"} need review."
                    notificationNeedsAttention -> "Notifications need review."
                    else -> "$permissionIssueCount data permission ${if (permissionIssueCount == 1) "issue needs" else "issues need"} review."
                }
                Text(detail, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
            }
            if (notificationNeedsAttention && onDismissNotification != null) {
                androidx.compose.material3.IconButton(onClick = onDismissNotification) {
                    Icon(
                        Icons.Outlined.Close,
                        contentDescription = "Dismiss notifications warning",
                        tint = OmTheme.colors.textSecondary,
                    )
                }
            }
        }
    }
}

/** One row when Android does not let Omnesis notify; a tap asks for it, or opens Android's settings. For a [GroupedSection]. */
@Composable
internal fun NotificationHealthBanner(
    status: String,
    /** Asks Android for the permission; offered only while it has never been answered. */
    onTurnOn: (() -> Unit)? = null,
    onRepair: () -> Unit,
) {
    if (status == "healthy") return
    val turnOn = onTurnOn.takeIf { status == "not-determined" }
    GroupedRow(
        if (turnOn != null) "Turn on notifications" else if (status == "not-determined") "Notifications aren't set up" else "Notifications are disabled",
        icon = Icons.Outlined.WarningAmber,
        iconColor = OmTheme.colors.warning,
        opensPage = turnOn == null,
        onClick = turnOn ?: onRepair,
    )
}
