// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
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
    val style = MaterialTheme.typography.bodyMedium
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // Beside the first line, however many lines there are.
        Box(Modifier.height(with(LocalDensity.current) { style.lineHeight.toDp() }), contentAlignment = Alignment.Center) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(color))
        }
        Text(text, style = style, fontWeight = FontWeight.Medium, color = color)
    }
}

/** The rows of a [RowGroup]. Each call adds one row, and the group puts the hairlines between them. */
internal class RowGroupScope(private val resources: Resources) {
    internal class Entry(val startsAtIcon: Boolean, val content: @Composable () -> Unit)

    internal val rows = mutableListOf<Entry>()

    /** A string to name a row with; the rows are described outside composition. */
    fun text(@StringRes id: Int, vararg args: Any): String = resources.getString(id, *args)

    /** Any content on the group's own insets. [hasIcon] says that its text starts after an icon. */
    fun row(hasIcon: Boolean = false, content: @Composable () -> Unit) {
        rows += Entry(hasIcon, content)
    }

    /** A row that opens another page. */
    fun link(title: String, caption: String? = null, icon: ImageVector? = null, value: String? = null, onClick: () -> Unit) =
        row(icon != null) { GroupedRow(title, caption, icon, value, onClick = onClick, opensPage = true) }

    /** A row that acts at once, in the accent colour, or in red when it takes something away. While [running] it shows a spinner. */
    fun action(
        title: String,
        caption: String? = null,
        icon: ImageVector? = null,
        danger: Boolean = false,
        enabled: Boolean = true,
        value: String? = null,
        running: Boolean = false,
        onClick: () -> Unit,
    ) = row(icon != null) {
        val c = OmTheme.colors
        val tint = if (!enabled && !running) c.textMuted else if (danger) c.danger else c.accent
        GroupedRow(
            title, caption, icon, value,
            titleColor = tint,
            iconColor = tint,
            enabled = enabled && !running,
            trailing = if (running) ({ RowSpinner() }) else null,
            onClick = onClick,
        )
    }

    /** One of several answers: the picked one has a check mark. [note] is a caution under the caption. */
    fun choice(title: String, selected: Boolean, caption: String? = null, note: String? = null, onSelect: () -> Unit) = row {
        val c = OmTheme.colors
        GroupedRow(
            title, caption,
            modifier = Modifier.selectable(selected, role = Role.RadioButton, onClick = onSelect),
            note = note,
            trailing = {
                Box(Modifier.size(24.dp)) {
                    if (selected) Icon(Icons.Filled.Check, contentDescription = null, tint = c.accent)
                }
            },
        )
    }

    /** A fact: what it is, and its value at the end of the row. */
    fun value(title: String, value: String, caption: String? = null) = row { GroupedRow(title, caption, value = value) }

    /** A sentence on its own, where there are no rows to show. */
    fun note(text: String) = row {
        GroupedContent { Text(text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary) }
    }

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

@Composable
internal fun RowGroup(
    modifier: Modifier = Modifier,
    header: String? = null,
    footer: String? = null,
    /** What the group's last action did, or why it failed. */
    outcome: ActionOutcome? = null,
    rows: RowGroupScope.() -> Unit,
) {
    val entries = RowGroupScope(LocalContext.current.resources).apply(rows).rows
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
                    HorizontalDivider(
                        Modifier.padding(start = if (entry.startsAtIcon) TextAfterIcon else OmSpacing.lg, end = OmSpacing.lg),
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
        outcome?.let { ActionOutcomeLine(it, Modifier.padding(horizontal = OmSpacing.xs).padding(top = OmSpacing.sm)) }
    }
}

/** What an action did, or why it did not work, under the group that holds it. */
data class ActionOutcome(val text: String, val failed: Boolean = false)

@Composable
internal fun ActionOutcomeLine(outcome: ActionOutcome, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    val tint = if (outcome.failed) c.danger else c.textSecondary
    Row(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Icon(
            if (outcome.failed) Icons.Filled.Warning else Icons.Outlined.CheckCircle,
            contentDescription = null,
            tint = tint,
            modifier = Modifier.padding(top = 1.dp).size(16.dp),
        )
        Text(outcome.text, style = MaterialTheme.typography.bodySmall, color = tint)
    }
}

@Composable
private fun RowSpinner() {
    val c = OmTheme.colors
    val size = Modifier.size(18.dp)
    // An endless animation never settles in a still render.
    if (LocalInspectionMode.current) {
        CircularProgressIndicator(progress = { 0.7f }, modifier = size, color = c.accent, strokeWidth = 2.dp)
    } else {
        CircularProgressIndicator(modifier = size, color = c.accent, strokeWidth = 2.dp)
    }
}

/** The one filled button at the foot of a [GroupedSheetBody]. */
internal data class SheetConfirm(val title: String, val danger: Boolean = false, val enabled: Boolean = true, val onConfirm: () -> Unit)

/** A question asked over a page, on the page's own background. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GroupedSheet(onDismiss: () -> Unit, content: @Composable () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = OmTheme.colors.bgPrimary,
        contentColor = OmTheme.colors.textPrimary,
    ) { content() }
}

/** The content of a [GroupedSheet]: its title, groups of rows that scroll, then leaving it and the one thing it does. */
@Composable
internal fun GroupedSheetBody(
    title: String,
    cancelTitle: String,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    detail: String? = null,
    confirm: SheetConfirm? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = OmTheme.colors
    Column(modifier.fillMaxWidth().imePadding()) {
        Column(
            Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = OmSpacing.lg)
                .padding(bottom = OmSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
        ) {
            PageHeader(title, detail = detail)
            content()
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg).padding(bottom = OmSpacing.lg),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm, Alignment.End),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(cancelTitle, color = c.textSecondary) }
            confirm?.let { GroupedConfirmButton(it, Modifier.weight(1f)) }
        }
    }
}

/** The filled button of a page or sheet, red when it takes something away. */
@Composable
internal fun GroupedConfirmButton(confirm: SheetConfirm, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    Button(
        onClick = confirm.onConfirm,
        enabled = confirm.enabled,
        modifier = modifier.heightIn(min = 48.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (confirm.danger) scheme.error else scheme.primary,
            contentColor = if (confirm.danger) scheme.onError else scheme.onPrimary,
        ),
    ) { Text(confirm.title, textAlign = TextAlign.Center) }
}

/** The other way on, beside a page's filled button: the same shape, outlined. */
@Composable
internal fun GroupedSecondaryButton(label: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    val c = OmTheme.colors
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().heightIn(min = 48.dp),
        border = BorderStroke(1.dp, c.border),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = c.accent, disabledContentColor = c.textMuted),
    ) { Text(label, textAlign = TextAlign.Center) }
}

/** Text behind one row: the row opens and closes it in place. */
@Composable
internal fun FoldedGroup(title: String, modifier: Modifier = Modifier, initiallyOpen: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    var open by rememberSaveable { mutableStateOf(initiallyOpen) }
    val c = OmTheme.colors
    RowGroup(modifier) {
        row {
            GroupedRow(
                title,
                modifier = Modifier.toggleable(open, role = Role.Button) { open = it },
                trailing = {
                    Icon(if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = c.textMuted)
                },
            )
        }
        if (open) row { GroupedContent(content = content) }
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
    captionColor: Color = OmTheme.colors.textSecondary,
    note: String? = null,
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
            caption?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = captionColor) }
            note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.warning) }
        }
        value?.let {
            Text(it, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = c.textSecondary, textAlign = TextAlign.End)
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
    modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
    verticalArrangement = Arrangement.spacedBy(OmSpacing.sm, Alignment.CenterVertically),
    content = content,
)

/** Something typed, under its name, on the group's own surface. All of it takes the touch. */
@Composable
internal fun GroupedTextField(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    secret: Boolean = false,
    lines: Int = 1,
    enabled: Boolean = true,
    problem: String? = null,
    /** False where the page already says what the value is. */
    showsLabel: Boolean = true,
    keyboardType: KeyboardType = KeyboardType.Text,
    onSend: (() -> Unit)? = null,
) {
    val c = OmTheme.colors
    BasicTextField(
        value = value,
        onValueChange = onChange,
        enabled = enabled,
        singleLine = lines == 1,
        minLines = lines,
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = if (enabled) c.textPrimary else c.textMuted),
        cursorBrush = SolidColor(c.accent),
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(
            capitalization = KeyboardCapitalization.None,
            autoCorrectEnabled = false,
            keyboardType = if (secret) KeyboardType.Password else keyboardType,
            imeAction = if (onSend != null) ImeAction.Send else ImeAction.Default,
        ),
        keyboardActions = KeyboardActions(onSend = { onSend?.invoke() }),
        modifier = modifier.fillMaxWidth().heightIn(min = 48.dp).semantics {
            contentDescription = label
            problem?.let { error(it) }
        },
    ) { field ->
        Column(verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically)) {
            if (showsLabel) Text(label, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            Box {
                if (value.isEmpty() && !placeholder.isNullOrEmpty()) {
                    Text(placeholder, style = MaterialTheme.typography.bodyLarge, color = c.textMuted)
                }
                field()
            }
        }
    }
}

/** A setting with a few answers: its name, the picked one, and the others in a menu. */
@Composable
internal fun GroupedMenu(label: String, selected: String, choices: List<Pair<String, String>>, enabled: Boolean = true, onSelect: (String) -> Unit) {
    val c = OmTheme.colors
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth().clickable(enabled, role = Role.DropdownList) { open = true }.heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            Text(
                selected,
                Modifier.weight(1f),
                style = MaterialTheme.typography.bodyMedium,
                color = c.textSecondary,
                textAlign = TextAlign.End,
            )
            Icon(Icons.Outlined.UnfoldMore, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
        }
        Box(Modifier.align(Alignment.BottomEnd)) {
            DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = c.bgTertiary) {
                choices.forEach { (value, name) ->
                    DropdownMenuItem(
                        text = { Text(name, color = c.textPrimary) },
                        onClick = {
                            open = false
                            onSelect(value)
                        },
                    )
                }
            }
        }
    }
}

/** What is wrong with the value above it. */
@Composable
internal fun GroupedProblem(text: String) = ActionOutcomeLine(ActionOutcome(text, failed = true))

private val IconSize = 22.dp
private val TextAfterIcon = OmSpacing.lg + IconSize + OmSpacing.md
