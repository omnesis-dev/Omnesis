// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/**
 * The layout of a page made of groups of rows: Settings, and every page that manages one thing.
 *
 * The page has one background. What it is about stands directly on that background in a [PageHeader]; everything else
 * is a [RowGroup] on the raised surface. A group draws a hairline between its rows, from a row's text to the group's
 * inset, and none after the last. What cannot be undone is alone in the last group.
 */
@Composable
internal fun PageHeader(title: String, modifier: Modifier = Modifier, detail: String? = null, status: @Composable () -> Unit = {}) {
    val c = OmTheme.colors
    Column(modifier.fillMaxWidth().padding(horizontal = OmSpacing.xs), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Text(
            title,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
            color = c.textPrimary,
            modifier = Modifier.semantics { heading() },
        )
        status()
        detail?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
    }
}

/** How the thing on the page is doing: a dot and a word in the same colour. */
@Composable
internal fun StatusLine(text: String, color: Color) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(color))
        Text(text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = color)
    }
}

/** The rows of a [RowGroup]. Each call adds one row, and the group puts the hairlines between them. */
internal class RowGroupScope {
    internal class Entry(val leading: Dp, val content: @Composable () -> Unit)

    internal val rows = mutableListOf<Entry>()

    /**
     * Any content on the group's own insets. [hasIcon] says that its text starts after an icon, and [leading] is the
     * width of whatever else its text starts after.
     */
    fun row(hasIcon: Boolean = false, leading: Dp = if (hasIcon) IconSize else 0.dp, content: @Composable () -> Unit) {
        rows += Entry(leading, content)
    }

    /** A row that opens another page. */
    fun link(
        title: String,
        caption: String? = null,
        icon: ImageVector? = null,
        value: String? = null,
        modifier: Modifier = Modifier,
        onClick: () -> Unit,
    ) = row(icon != null) { GroupedRow(title, caption, icon, value, modifier, onClick = onClick, opensPage = true) }

    /**
     * A row that acts at once, in the accent colour, or in red when it takes something away. [running] shows its
     * progress in place.
     */
    fun action(
        title: String,
        caption: String? = null,
        icon: ImageVector? = null,
        danger: Boolean = false,
        enabled: Boolean = true,
        running: Boolean = false,
        modifier: Modifier = Modifier,
        onClick: () -> Unit,
    ) = row(icon != null) {
        val c = OmTheme.colors
        val tint = if (!enabled && !running) c.textMuted else if (danger) c.danger else c.accent
        GroupedRow(
            title, caption, icon,
            modifier = modifier,
            titleColor = tint,
            iconColor = tint,
            enabled = enabled && !running,
            trailing = if (running) ({ OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp) }) else null,
            onClick = onClick,
        )
    }

    /** How something the owner just asked for went, under the row that did it. */
    fun outcome(text: String, failed: Boolean) = row { GroupedContent { GroupedOutcome(text, failed) } }

    /** A row that opens in place: what only somebody looking into the thing needs. */
    fun details(
        title: String,
        open: Boolean,
        modifier: Modifier = Modifier,
        icon: ImageVector? = Icons.Outlined.Info,
        onToggle: () -> Unit,
    ) = row(icon != null) {
        val turn = if (open) 180f else 0f
        GroupedRow(
            title,
            icon = icon,
            modifier = modifier,
            trailing = {
                Icon(
                    Icons.Outlined.KeyboardArrowDown,
                    contentDescription = null,
                    tint = OmTheme.colors.textMuted,
                    modifier = Modifier.size(20.dp).rotate(turn),
                )
            },
            onClick = onToggle,
        )
    }

    /** A fact: what it is, and its value at the end of the row. */
    fun value(title: String, value: String, caption: String? = null) = row { GroupedRow(title, caption, value = value) }

    fun toggle(title: String, checked: Boolean, caption: String? = null, enabled: Boolean = true, onChange: (Boolean) -> Unit) = row {
        GroupedRow(
            title,
            caption,
            modifier = Modifier.toggleable(checked, enabled, Role.Switch, onChange),
            trailing = {
                Switch(checked, onCheckedChange = null, enabled = enabled, colors = SwitchDefaults.colors(checkedTrackColor = OmTheme.colors.accent))
            },
        )
    }
}

/** The body of a grouped page: one background, one scroll, and even space between the groups. */
@Composable
internal fun GroupedPage(modifier: Modifier = Modifier, scroll: ScrollState = rememberScrollState(), content: @Composable ColumnScope.() -> Unit) =
    Column(
        modifier
            .fillMaxSize()
            .background(OmTheme.colors.bgPrimary)
            .verticalScroll(scroll)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md)
            .padding(bottom = OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
        content = content,
    )

/** A group's heading with how many rows it holds. */
internal fun countedHeading(title: String, count: Int): String = "$title · $count"

@Composable
internal fun RowGroup(modifier: Modifier = Modifier, header: String? = null, footer: String? = null, rows: RowGroupScope.() -> Unit) {
    val entries = RowGroupScope().apply(rows).rows
    if (entries.isEmpty()) return
    val c = OmTheme.colors
    Column(modifier.fillMaxWidth()) {
        header?.let {
            Text(
                it,
                style = MaterialTheme.typography.titleSmall,
                color = c.textSecondary,
                modifier = Modifier.padding(horizontal = OmSpacing.xs).padding(bottom = OmSpacing.sm).semantics { heading() },
            )
        }
        OmnesisCard(Modifier.fillMaxWidth(), padding = 0.dp) {
            entries.forEachIndexed { index, entry ->
                if (index > 0) {
                    val beforeText = if (entry.leading > 0.dp) entry.leading + OmSpacing.md else 0.dp
                    HorizontalDivider(
                        Modifier.padding(start = OmSpacing.lg + beforeText, end = OmSpacing.lg),
                        thickness = 1.dp,
                        color = c.borderLight,
                    )
                }
                entry.content()
            }
        }
        footer?.let {
            Text(
                it,
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
                modifier = Modifier.padding(horizontal = OmSpacing.xs).padding(top = OmSpacing.sm),
            )
        }
    }
}

/** The content of one row: a thin icon when the group uses them, what it is, and one quiet line under it. */
@Composable
internal fun GroupedRow(
    title: String,
    caption: String? = null,
    icon: ImageVector? = null,
    value: String? = null,
    modifier: Modifier = Modifier,
    titleColor: Color = OmTheme.colors.textPrimary,
    iconColor: Color = OmTheme.colors.accent,
    enabled: Boolean = true,
    opensPage: Boolean = false,
    trailing: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
) {
    val c = OmTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .then(if (onClick == null) Modifier else Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick))
            .heightIn(min = 52.dp)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        icon?.let { Icon(it, contentDescription = null, tint = iconColor, modifier = Modifier.size(IconSize)) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = titleColor)
            caption?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
        }
        value?.let {
            Text(it, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary, textAlign = TextAlign.End)
        }
        trailing?.invoke()
        if (opensPage) {
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
        }
    }
}

/** How something the owner just asked for went. */
@Composable
internal fun GroupedOutcome(text: String, failed: Boolean, modifier: Modifier = Modifier) {
    val tint = if (failed) OmTheme.colors.danger else OmTheme.colors.success
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Icon(
            if (failed) Icons.Outlined.ErrorOutline else Icons.Outlined.CheckCircle,
            contentDescription = null,
            tint = tint,
            modifier = Modifier.padding(top = 1.dp).size(18.dp),
        )
        Text(text, style = MaterialTheme.typography.bodyMedium, color = tint)
    }
}

/** Content of a group that is not a plain row, on the same insets. */
@Composable
internal fun GroupedContent(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
    verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    content = content,
)

private val IconSize = 22.dp
