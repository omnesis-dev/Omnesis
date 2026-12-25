// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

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

/**
 * The content of a [GroupedSheet] whose rows act at once, so it has nothing to confirm: a title and groups that
 * scroll. With [onBack] it is a page opened from another one in the same sheet.
 */
@Composable
internal fun GroupedSheetPage(
    title: String,
    modifier: Modifier = Modifier,
    detail: String? = null,
    mark: (@Composable () -> Unit)? = null,
    onBack: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    onBack?.let { BackHandler(onBack = it) }
    Column(
        modifier
            .fillMaxWidth()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OmSpacing.lg)
            .padding(bottom = OmSpacing.xl),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
    ) {
        Column {
            onBack?.let {
                // Its symbol lines up with the title under it.
                IconButton(onClick = it, modifier = Modifier.offset(x = (-8).dp)) {
                    Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.gateway_settings_back), tint = OmTheme.colors.textPrimary)
                }
            }
            PageHeader(title, detail = detail, mark = mark)
        }
        content()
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
    /** Takes line breaks, and grows from [lines] with what is typed. */
    multiline: Boolean = lines > 1,
    enabled: Boolean = true,
    problem: String? = null,
    /** False where the page already says what the value is. */
    showsLabel: Boolean = true,
    keyboardType: KeyboardType = KeyboardType.Text,
    /** For something written as prose: the keyboard capitalises and corrects it. */
    prose: Boolean = false,
    monospace: Boolean = false,
    onSend: (() -> Unit)? = null,
) {
    val c = OmTheme.colors
    val typed = MaterialTheme.typography.bodyLarge.let { if (monospace) it.copy(fontFamily = FontFamily.Monospace) else it }
    BasicTextField(
        value = value,
        onValueChange = onChange,
        enabled = enabled,
        singleLine = !multiline,
        minLines = lines,
        textStyle = typed.copy(color = if (enabled) c.textPrimary else c.textMuted),
        cursorBrush = SolidColor(c.accent),
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(
            capitalization = if (prose) KeyboardCapitalization.Sentences else KeyboardCapitalization.None,
            autoCorrectEnabled = prose,
            keyboardType = if (secret) KeyboardType.Password else keyboardType,
            imeAction = if (onSend != null) ImeAction.Send else ImeAction.Default,
        ),
        keyboardActions = KeyboardActions(onSend = { onSend?.invoke() }),
        modifier = modifier.fillMaxWidth().semantics {
            contentDescription = label
            problem?.let { error(it) }
        },
    ) { field ->
        Column(verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically)) {
            if (showsLabel) Text(label, style = MaterialTheme.typography.bodySmall, color = if (problem == null) c.textSecondary else c.danger)
            Box {
                if (value.isEmpty() && !placeholder.isNullOrEmpty()) {
                    Text(placeholder, style = typed, color = c.textMuted)
                }
                field()
            }
        }
    }
}

/** Narrows the list under it. It stands on the page by itself, on the groups' own surface. */
@Composable
internal fun GroupedSearchField(query: String, label: String, onQuery: (String) -> Unit) {
    val c = OmTheme.colors
    BasicTextField(
        value = query,
        onValueChange = onQuery,
        singleLine = true,
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = c.textPrimary),
        cursorBrush = SolidColor(c.accent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = label },
    ) { field ->
        Row(
            Modifier
                .clip(RoundedCornerShape(OmRadius.large))
                .background(c.bgSecondary)
                .heightIn(min = 48.dp)
                .padding(horizontal = OmSpacing.lg),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Outlined.Search, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(22.dp))
            Box(Modifier.weight(1f)) {
                if (query.isEmpty()) Text(label, style = MaterialTheme.typography.bodyLarge, color = c.textMuted)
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
