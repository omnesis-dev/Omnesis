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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.ParentDataModifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/**
 * A group of rows on the raised surface, with its heading above and its explanation below. Every composable directly
 * inside is one row, carries the group's insets itself, and gets a hairline above it unless it is the first.
 */
@Composable
internal fun GroupedSection(
    header: String? = null,
    footer: String? = null,
    modifier: Modifier = Modifier,
    /** What the group's last action did, or why it failed. */
    outcome: ActionOutcome? = null,
    rows: @Composable () -> Unit,
) {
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
        OmnesisCard(Modifier.fillMaxWidth(), padding = 0.dp) { HairlineColumn(rows) }
        if (!footer.isNullOrEmpty()) {
            Text(
                footer,
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
                modifier = Modifier.padding(horizontal = OmSpacing.xs).padding(top = OmSpacing.sm),
            )
        }
        outcome?.let { GroupedOutcome(it.text, it.failed, Modifier.padding(horizontal = OmSpacing.xs).padding(top = OmSpacing.sm)) }
    }
}

/** Where the hairline above a row starts, when that is not the group's own inset. */
private class HairlineStart(val start: Dp?) : ParentDataModifier {
    override fun Density.modifyParentData(parentData: Any?) = this@HairlineStart
}

/** Starts the hairline above this row at [start], where its text does. */
internal fun Modifier.hairlineFrom(start: Dp): Modifier = then(HairlineStart(start))

/** Leaves out the hairline above this row, which only says what is wrong with the row over it, or how that went. */
internal fun Modifier.joinedAbove(): Modifier = then(HairlineStart(null))

/** Rows one under the other, with a hairline from a row's text to the group's inset between two of them. */
@Composable
internal fun HairlineColumn(rows: @Composable () -> Unit) {
    val color = OmTheme.colors.borderLight
    // Where each hairline starts. Set while placing, read while drawing.
    var lines by remember { mutableStateOf(emptyList<Offset>()) }
    Layout(
        rows,
        Modifier.fillMaxWidth().drawBehind {
            lines.forEach { drawLine(color, it, Offset(size.width - OmSpacing.lg.toPx(), it.y), 1.dp.toPx()) }
        },
    ) { measurables, constraints ->
        val placed = measurables.map { it.measure(constraints.copy(minHeight = 0)) to (it.parentData as? HairlineStart) }
        layout(constraints.maxWidth, placed.sumOf { it.first.height }) {
            var y = 0
            val found = mutableListOf<Offset>()
            placed.forEach { (row, start) ->
                val from = if (start == null) OmSpacing.lg else start.start
                if (y > 0 && row.height > 0 && from != null) found += Offset(from.toPx(), y.toFloat())
                row.place(0, y)
                y += row.height
            }
            lines = found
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
    /** When the value says that something needs attention. */
    valueColor: Color? = null,
    titleColor: Color = OmTheme.colors.textPrimary,
    titleWeight: FontWeight? = null,
    /** Cuts the title at the end of its line, for a name of any length whose page shows it in full. */
    titleOnOneLine: Boolean = false,
    iconColor: Color = OmTheme.colors.accent,
    /** Keeps the icon beside the title when the row holds a paragraph. */
    iconOnTop: Boolean = false,
    /** When the caption says that something needs attention. */
    captionColor: Color? = null,
    /** A dot before the caption, for a thing that is live. */
    dot: Color? = null,
    /** A small symbol right after the title. */
    titleMark: (@Composable () -> Unit)? = null,
    /** A small symbol right after the caption. */
    captionMark: (@Composable () -> Unit)? = null,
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
        verticalAlignment = if (iconOnTop) Alignment.Top else Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        leading?.invoke()
        icon?.let { Icon(it, contentDescription = null, tint = iconColor, modifier = (if (iconOnTop) Modifier.onFirstLine(RowIconSize, MaterialTheme.typography.bodyLarge) else Modifier).size(RowIconSize)) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Marked(titleMark) {
                Text(
                    title,
                    it,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = titleWeight,
                    color = titleColor,
                    maxLines = if (titleOnOneLine) 1 else Int.MAX_VALUE,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            caption?.let {
                Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    // Centred on the first line of the caption, whatever the text size.
                    dot?.let { color ->
                        Box(Modifier.onFirstLine(7.dp, MaterialTheme.typography.bodySmall).size(7.dp).clip(CircleShape).background(color))
                    }
                    Marked(captionMark) { modifier ->
                        Text(it, modifier, style = MaterialTheme.typography.bodySmall, color = captionColor ?: c.textSecondary)
                    }
                }
            }
            extra?.invoke()
            note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = noteColor) }
            if (valueBelow) value?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = valueColor ?: c.textSecondary) }
        }
        if (!valueBelow) {
            value?.let {
                Text(
                    it,
                    Modifier.widthIn(max = 180.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = valueColor ?: c.textSecondary,
                    textAlign = TextAlign.End,
                )
            }
        }
        trailing?.invoke()
        if (opensPage) {
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
        }
    }
}

/** Moves a symbol of [size] down to the middle of the first line of the text beside it, whatever the text size. */
@Composable
internal fun Modifier.onFirstLine(size: Dp, style: TextStyle): Modifier {
    val line = with(LocalDensity.current) { style.lineHeight.toDp() }
    return padding(top = ((line - size) / 2).coerceAtLeast(0.dp))
}

/** Words with a small symbol right after them. The words wrap; the symbol keeps its place beside them. */
@Composable
internal fun Marked(mark: (@Composable () -> Unit)?, words: @Composable (Modifier) -> Unit) {
    if (mark == null) return words(Modifier)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        words(Modifier.weight(1f, fill = false))
        mark()
    }
}

/**
 * Content of a group that is not a plain row, on the same insets. When [joined], it continues the row over it: no
 * hairline and no space of its own between the two.
 */
@Composable
internal fun GroupedContent(modifier: Modifier = Modifier, joined: Boolean = false, content: @Composable ColumnScope.() -> Unit) = Column(
    (if (joined) modifier.joinedAbove() else modifier).fillMaxWidth()
        .padding(start = OmSpacing.lg, end = OmSpacing.lg, top = if (joined) 0.dp else OmSpacing.md, bottom = OmSpacing.md),
    verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    content = content,
)

/** A row that opens another page. */
@Composable
internal fun LinkRow(title: String, caption: String? = null, icon: ImageVector? = null, value: String? = null, onClick: () -> Unit) =
    GroupedRow(title, caption, icon, value, opensPage = true, onClick = onClick)

/**
 * A row that acts at once: in the accent colour, or in red when it takes something away. While [busy], it shows that
 * it is working and takes no other tap.
 */
@Composable
internal fun ActionRow(
    title: String,
    caption: String? = null,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    danger: Boolean = false,
    busy: Boolean = false,
    value: String? = null,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val c = OmTheme.colors
    val tint = if (!enabled && !busy) c.textMuted else if (danger) c.danger else c.accent
    GroupedRow(
        title,
        caption,
        icon,
        value,
        modifier,
        titleColor = tint,
        iconColor = tint,
        enabled = enabled && !busy,
        trailing = if (busy) ({ OmSpinner(Modifier.size(18.dp), color = c.accent, strokeWidth = 2.dp) }) else null,
        onClick = onClick,
    )
}

/** A fact: what it is, and its value at the end of the row. */
@Composable
internal fun ValueRow(title: String, value: String, caption: String? = null) = GroupedRow(title, caption, value = value)

@Composable
internal fun ToggleRow(title: String, checked: Boolean, enabled: Boolean = true, caption: String? = null, onChange: (Boolean) -> Unit) = GroupedRow(
    title,
    caption,
    modifier = Modifier.toggleable(checked, enabled, Role.Switch, onChange),
    trailing = { GroupedSwitch(checked, enabled) },
)

/** The switch of a row that is itself what is tapped. */
@Composable
internal fun GroupedSwitch(checked: Boolean, enabled: Boolean = true) =
    Switch(checked, onCheckedChange = null, enabled = enabled, colors = SwitchDefaults.colors(checkedTrackColor = OmTheme.colors.accent))

/** A row that shows or hides the [rows] under it: details that few people need. */
@Composable
internal fun DisclosureRow(
    title: String,
    caption: String? = null,
    icon: ImageVector? = null,
    iconColor: Color = OmTheme.colors.accent,
    initiallyOpen: Boolean = false,
    /** Names the row for a test. */
    tag: String? = null,
    rows: @Composable () -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(initiallyOpen) }
    DisclosureHead(title, open, tag?.let { Modifier.testTag(it) } ?: Modifier, caption, icon, iconColor) { open = !open }
    if (open) rows()
}

/** The row that is tapped to show or hide what is under it. */
@Composable
internal fun DisclosureHead(
    title: String,
    open: Boolean,
    modifier: Modifier = Modifier,
    caption: String? = null,
    icon: ImageVector? = null,
    iconColor: Color = OmTheme.colors.accent,
    onToggle: () -> Unit,
) {
    val state = stringResource(if (open) R.string.common_expanded else R.string.common_collapsed)
    GroupedRow(
        title,
        caption,
        icon,
        iconColor = iconColor,
        modifier = modifier.semantics { stateDescription = state },
        trailing = {
            Icon(
                if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                contentDescription = null,
                tint = OmTheme.colors.textMuted,
                modifier = Modifier.size(20.dp),
            )
        },
        onClick = onToggle,
    )
}

/** Text behind one row: the row opens and closes it in place. */
@Composable
internal fun FoldedGroup(title: String, modifier: Modifier = Modifier, initiallyOpen: Boolean = false, content: @Composable ColumnScope.() -> Unit) =
    GroupedSection(modifier = modifier) {
        DisclosureRow(title, initiallyOpen = initiallyOpen) { GroupedContent(content = content) }
    }

/** One of several exclusive answers. [extra] states more about it under its caption, and [note] is a caution. */
@Composable
internal fun PickRow(
    title: String,
    selected: Boolean,
    enabled: Boolean = true,
    caption: String? = null,
    note: String? = null,
    extra: (@Composable () -> Unit)? = null,
    modifier: Modifier = Modifier,
    /** A small symbol right after the title. */
    titleMark: (@Composable () -> Unit)? = null,
    /** Something else to do with this answer, at the end of its row. */
    trailing: (@Composable () -> Unit)? = null,
    /** Null for the answer that stands, where picking it again would mean nothing. */
    onPick: (() -> Unit)?,
) {
    val c = OmTheme.colors
    Row(
        modifier.hairlineFrom(TextAfterIcon).fillMaxWidth()
            .selectable(selected, enabled && onPick != null, Role.RadioButton) { onPick?.invoke() }
            .heightIn(min = 52.dp).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        RadioButton(selected, onClick = null, Modifier.size(22.dp), enabled, RadioButtonDefaults.colors(selectedColor = c.accent, unselectedColor = c.textMuted))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Marked(titleMark) {
                Text(title, it, style = MaterialTheme.typography.bodyLarge, color = if (enabled) c.textPrimary else c.textMuted)
            }
            caption?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
            extra?.invoke()
            note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.warning) }
        }
        trailing?.invoke()
    }
}

/** What an action did, or why it did not work. */
data class ActionOutcome(val text: String, val failed: Boolean = false)

/** How something the owner just asked for went, or what is wrong with the value above it. */
@Composable
internal fun GroupedOutcome(text: String, failed: Boolean, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    Row(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Icon(
            if (failed) Icons.Outlined.ErrorOutline else Icons.Outlined.CheckCircle,
            contentDescription = null,
            tint = if (failed) c.danger else c.success,
            modifier = Modifier.onFirstLine(16.dp, MaterialTheme.typography.bodySmall).size(16.dp),
        )
        Text(text, style = MaterialTheme.typography.bodySmall, color = if (failed) c.danger else c.textSecondary)
    }
}

/** What an icon at the start of a row measures. */
internal val RowIconSize = 22.dp

/** Where the text of a row starts when it has an icon. */
internal val TextAfterIcon = OmSpacing.lg + RowIconSize + OmSpacing.md
