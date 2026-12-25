// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/** The rows of a [RecordingGroup], with hairlines between them. */
internal class RecordingGroupScope {
    internal class Entry(val textStart: Dp, val content: @Composable () -> Unit)

    internal val rows = mutableListOf<Entry>()

    /** One row. [leading] is the width of what stands before its text, so the hairline above starts at the text. */
    fun row(leading: Dp = 0.dp, content: @Composable () -> Unit) {
        rows += Entry(if (leading > 0.dp) OmSpacing.lg + leading + OmSpacing.md else OmSpacing.lg, content)
    }

    /** A row that acts, in the accent colour, or in red when it takes something away. */
    fun action(
        title: String,
        icon: ImageVector,
        modifier: Modifier = Modifier,
        enabled: Boolean = true,
        danger: Boolean = false,
        onClick: () -> Unit,
    ) = row(IconSize) {
        val c = OmTheme.colors
        val tint = if (!enabled) c.textMuted else if (danger) c.danger else c.accent
        GroupRow(modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick)) {
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(IconSize))
            Text(title, style = MaterialTheme.typography.bodyLarge, color = tint, modifier = Modifier.weight(1f))
        }
    }
}

/** A heading on the page's background, the rows that belong together, and what there is to know about them. */
@Composable
internal fun RecordingGroup(title: String? = null, note: String? = null, rows: RecordingGroupScope.() -> Unit) {
    val entries = RecordingGroupScope().apply(rows).rows
    if (entries.isEmpty()) return
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        title?.let { GroupTitle(it) }
        OmnesisCard(Modifier.fillMaxWidth(), padding = 0.dp) {
            entries.forEachIndexed { index, entry ->
                if (index > 0) HorizontalDivider(Modifier.padding(start = entry.textStart, end = OmSpacing.lg), 1.dp, c.borderLight)
                entry.content()
            }
        }
        note?.let { QuietText(it, Modifier.padding(horizontal = OmSpacing.xs)) }
    }
}

@Composable
internal fun GroupTitle(text: String) = Text(
    text,
    style = MaterialTheme.typography.titleSmall,
    color = OmTheme.colors.textSecondary,
    modifier = Modifier.padding(horizontal = OmSpacing.xs).semantics { heading() },
)

@Composable
internal fun GroupRow(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) = Row(
    modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    content = content,
)

/** Content of a group that is not one line, on the same insets. */
@Composable
internal fun GroupContent(content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxWidth().padding(OmSpacing.lg), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm), content = content)

internal val IconSize = 22.dp
