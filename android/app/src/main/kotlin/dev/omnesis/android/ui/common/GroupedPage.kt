// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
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
    internal val rows = mutableListOf<@Composable () -> Unit>()

    /** Any content on the group's own insets. [hasIcon] says that its text starts after an icon. */
    fun row(hasIcon: Boolean = false, content: @Composable () -> Unit) {
        rows += { Column(if (hasIcon) Modifier.hairlineFrom(TextAfterIcon) else Modifier) { content() } }
    }

    /** A row that opens another page. */
    fun link(title: String, caption: String? = null, icon: ImageVector? = null, value: String? = null, onClick: () -> Unit) {
        rows += { LinkRow(title, caption, icon, value, onClick) }
    }

    /** A row that acts at once, in the accent colour, or in red when it takes something away. */
    fun action(title: String, caption: String? = null, icon: ImageVector? = null, danger: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
        rows += { ActionRow(title, caption, icon, enabled, danger, onClick = onClick) }
    }

    /** A fact: what it is, and its value at the end of the row. */
    fun value(title: String, value: String, caption: String? = null) {
        rows += { ValueRow(title, value, caption) }
    }

    fun toggle(title: String, checked: Boolean, caption: String? = null, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
        rows += { ToggleRow(title, checked, enabled, caption, onChange) }
    }
}

/** A [GroupedSection] whose rows are listed rather than composed; it shows nothing when there are none. */
@Composable
internal fun RowGroup(modifier: Modifier = Modifier, header: String? = null, footer: String? = null, rows: RowGroupScope.() -> Unit) {
    val entries = RowGroupScope().apply(rows).rows
    if (entries.isNotEmpty()) GroupedSection(header, footer, modifier) { entries.forEach { it() } }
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
    titleWeight: FontWeight? = null,
    iconColor: Color = OmTheme.colors.accent,
    /** When the caption says that something needs attention. */
    captionColor: Color? = null,
    /** A dot before the caption, for a thing that is live. */
    dot: Color? = null,
    /** A second line under the caption, for what needs attention. */
    note: String? = null,
    noteColor: Color = OmTheme.colors.warning,
    enabled: Boolean = true,
    opensPage: Boolean = false,
    trailing: (@Composable () -> Unit)? = null,
    /** Stands in for [icon] when the picture is not a symbol, at the same 22dp. */
    leading: (@Composable () -> Unit)? = null,
    /** Shown under the caption when words alone do not say it, such as what an access level allows. */
    extra: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
) {
    val c = OmTheme.colors
    // At large text sizes a value beside a title leaves room for neither.
    val valueBelow = LocalDensity.current.fontScale > 1.3f
    Row(
        (if (icon == null && leading == null) modifier else modifier.hairlineFrom(TextAfterIcon))
            .fillMaxWidth()
            .then(if (onClick == null) Modifier else Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick))
            .heightIn(min = 52.dp)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        leading?.invoke()
        icon?.let { Icon(it, contentDescription = null, tint = iconColor, modifier = Modifier.size(IconSize)) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = titleWeight, color = titleColor)
            caption?.let {
                Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    // Centred on the first line of the caption, whatever the text size.
                    dot?.let { color ->
                        val line = with(LocalDensity.current) { MaterialTheme.typography.bodySmall.lineHeight.toDp() }
                        Box(Modifier.padding(top = (line - 7.dp) / 2).size(7.dp).clip(CircleShape).background(color))
                    }
                    Text(it, style = MaterialTheme.typography.bodySmall, color = captionColor ?: c.textSecondary)
                }
            }
            extra?.invoke()
            note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = noteColor) }
            if (valueBelow) value?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
        }
        if (!valueBelow) {
            value?.let {
                Text(it, Modifier.widthIn(max = 180.dp), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary, textAlign = TextAlign.End)
            }
        }
        trailing?.invoke()
        if (opensPage) {
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
        }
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
internal val TextAfterIcon = OmSpacing.lg + IconSize + OmSpacing.md
