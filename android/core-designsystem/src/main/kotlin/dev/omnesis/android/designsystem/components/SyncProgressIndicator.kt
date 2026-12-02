// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.designsystem.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import java.text.NumberFormat
import java.util.Locale

/**
 * The count beside a sync progress bar: "2,340 of 5,787" against a known
 * total, "1,204 so far" while the total is unknown, nothing before the first
 * item. It names no unit — the step's label already says what is counted.
 */
fun syncProgressCount(processed: Int, total: Int?, locale: Locale = Locale.getDefault()): String? {
    val format = NumberFormat.getIntegerInstance(locale)
    return when {
        total != null && total > 0 -> "${format.format(processed.coerceAtMost(total))} of ${format.format(total)}"
        processed > 0 -> "${format.format(processed)} so far"
        else -> null
    }
}

/** How full the bar is, or null when it should run indeterminate. */
fun syncProgressFraction(processed: Int, total: Int?): Float? =
    total?.takeIf { it > 0 }?.let { (processed.toFloat() / it).coerceIn(0f, 1f) }

/**
 * A running sync step: its [label] (the source's plain words, or "Syncing…"
 * before the step is named) with the [syncProgressCount] beside it, over a
 * thin bar — filled to [fraction], which defaults to [processed] of [total],
 * and indeterminate when there is none. [dense] sets it in the smaller type
 * of a list row.
 */
@Composable
fun SyncProgressIndicator(
    label: String?,
    processed: Int,
    total: Int?,
    modifier: Modifier = Modifier,
    fraction: Float? = syncProgressFraction(processed, total),
    dense: Boolean = false,
) {
    val c = OmTheme.colors
    val labelStyle = if (dense) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium
    val countStyle = if (dense) MaterialTheme.typography.labelSmall else MaterialTheme.typography.bodySmall
    Column(modifier, verticalArrangement = Arrangement.spacedBy(if (dense) 3.dp else OmSpacing.xs)) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            Text(
                label?.takeIf(String::isNotBlank) ?: "Syncing…",
                style = labelStyle,
                color = c.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            syncProgressCount(processed, total)?.let {
                Text(it, style = countStyle, color = c.textMuted, maxLines = 1)
            }
        }
        val barModifier = Modifier.fillMaxWidth().height(if (dense) 3.dp else 4.dp)
        when {
            fraction != null -> LinearProgressIndicator(
                progress = { fraction.coerceIn(0f, 1f) },
                modifier = barModifier,
                color = c.accent,
                trackColor = c.bgTertiary,
                strokeCap = StrokeCap.Round,
                gapSize = 0.dp,
                drawStopIndicator = {},
            )
            // The indeterminate bar animates forever, which never lets a
            // screenshot settle; inspection draws one still frame of it.
            LocalInspectionMode.current -> LinearProgressIndicator(
                progress = { INDETERMINATE_STILL_FRACTION },
                modifier = barModifier,
                color = c.accent,
                trackColor = c.bgTertiary,
                strokeCap = StrokeCap.Round,
                gapSize = 0.dp,
                drawStopIndicator = {},
            )
            else -> LinearProgressIndicator(
                modifier = barModifier,
                color = c.accent,
                trackColor = c.bgTertiary,
                strokeCap = StrokeCap.Round,
                gapSize = 0.dp,
            )
        }
    }
}

private const val INDETERMINATE_STILL_FRACTION = 0.3f
