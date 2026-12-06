// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.ReconnectedNotice

/** How long the re-pair confirmation stays before it dismisses itself. */
internal const val RECONNECTED_BANNER_MILLIS = 8_000L

/**
 * Confirms a re-pair: the gateway this phone is connected to now, with its address. It blocks
 * nothing and goes away when tapped or after [RECONNECTED_BANNER_MILLIS].
 */
@Composable
internal fun ReconnectedBanner(
    notice: ReconnectedNotice,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    OmnesisCard(
        modifier = modifier
            .fillMaxWidth()
            .clickable(onClickLabel = "Dismiss", role = Role.Button, onClick = onDismiss)
            .testTag("home.reconnectedBanner"),
        padding = OmSpacing.md,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            Icon(Icons.Outlined.CheckCircle, contentDescription = null, tint = c.success)
            Column(Modifier.weight(1f)) {
                Text(notice.title, fontWeight = FontWeight.SemiBold, color = c.textPrimary)
                Text(
                    notice.gatewayUrl,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = c.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            IconButton(onClick = onDismiss) {
                Icon(Icons.Outlined.Close, contentDescription = "Dismiss", tint = c.textMuted)
            }
        }
    }
}
