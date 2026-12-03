// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PrivacySubscriptionApprovalDetail
import dev.omnesis.android.transport.dto.PrivacyWatchTaskCopy
import dev.omnesis.android.transport.dto.PrivacyWatchTaskDestination

/**
 * Whether approving this request approves the Claude task its agent supplied too: a request still
 * waiting that shows a task waiting for the owner.
 */
internal fun PrivacySubscriptionApprovalDetail.approvesTask(): Boolean =
    status == "pending" && deliverTo?.awaitingOwner == true

/**
 * The Claude scheduled task an agent supplied as its watch's destination, on the watch request:
 * its trigger id and the connection allowed to ask about each firing. The task's token never
 * reaches the app.
 */
@Composable
internal fun PrivacyWatchTaskCard(task: PrivacyWatchTaskDestination) {
    val c = OmTheme.colors
    val copy = PrivacyWatchTaskCopy.of(task)
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Text(
            "Delivers to a Claude scheduled task",
            style = MaterialTheme.typography.titleSmall,
            color = c.textPrimary,
        )
        Column(
            Modifier
                .fillMaxWidth()
                .background(c.bgSecondary, RoundedCornerShape(OmRadius.medium))
                .padding(OmSpacing.md),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            Text(
                task.triggerId,
                style = MaterialTheme.typography.bodyMedium,
                fontFamily = FontFamily.Monospace,
                color = c.textPrimary,
                modifier = Modifier.testTag("privacy-watch-task-trigger"),
            )
            Text(copy.explanation, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            Text(copy.asker, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
            Text(
                copy.state,
                style = MaterialTheme.typography.bodySmall,
                color = if (task.awaitingOwner) c.warning else c.textSecondary,
            )
        }
    }
}
