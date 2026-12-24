// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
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
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.ParentDataModifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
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
    onClick: () -> Unit,
) {
    val c = OmTheme.colors
    val tint = if (!enabled || busy) c.textMuted else if (danger) c.danger else c.accent
    GroupedRow(
        title,
        caption,
        icon,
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
    val state = stringResource(if (open) R.string.common_expanded else R.string.common_collapsed)
    GroupedRow(
        title,
        caption,
        icon,
        iconColor = iconColor,
        modifier = (tag?.let { Modifier.testTag(it) } ?: Modifier).semantics { stateDescription = state },
        trailing = {
            Icon(
                if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                contentDescription = null,
                tint = OmTheme.colors.textMuted,
                modifier = Modifier.size(20.dp),
            )
        },
    ) { open = !open }
    if (open) rows()
}

/** One of several exclusive answers. [extra] states more about it under its caption. */
@Composable
internal fun PickRow(
    title: String,
    selected: Boolean,
    enabled: Boolean = true,
    caption: String? = null,
    extra: (@Composable () -> Unit)? = null,
    onPick: () -> Unit,
) {
    val c = OmTheme.colors
    Row(
        Modifier.hairlineFrom(TextAfterIcon).fillMaxWidth()
            .selectable(selected, enabled, Role.RadioButton, onPick)
            .heightIn(min = 52.dp).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        RadioButton(selected, onClick = null, Modifier.size(22.dp), enabled, RadioButtonDefaults.colors(selectedColor = c.accent, unselectedColor = c.textMuted))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = if (enabled) c.textPrimary else c.textMuted)
            caption?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
            extra?.invoke()
        }
    }
}
