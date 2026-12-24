// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisColors
import dev.omnesis.android.transport.sourcesetup.SourceFormField

internal val SetupBody = TextStyle(fontSize = 15.sp, lineHeight = 21.sp)
internal val SetupSmall = TextStyle(fontSize = 13.sp, lineHeight = 18.sp)

internal enum class NoteTone(val icon: ImageVector) {
    INFO(Icons.Filled.Info), SUCCESS(Icons.Filled.CheckCircle), WARNING(Icons.Filled.Warning), DANGER(Icons.Filled.Error);

    fun color(c: OmnesisColors): Color = when (this) {
        INFO -> c.accent
        SUCCESS -> c.success
        WARNING -> c.warning
        DANGER -> c.danger
    }
}

/** A short message in a tinted box, with an optional title above it. */
@Composable
internal fun SetupNote(tone: NoteTone, title: String? = null, text: String? = null, details: List<String> = emptyList()) {
    val c = OmTheme.colors
    val tint = tone.color(c)
    Row(
        Modifier
            .fillMaxWidth()
            .background(tint.copy(alpha = 0.1f), RoundedCornerShape(OmRadius.large))
            .padding(OmSpacing.md)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Icon(tone.icon, contentDescription = null, tint = tint, modifier = Modifier.padding(top = 2.dp).size(18.dp))
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            title?.let { Text(it, style = SetupBody, fontWeight = FontWeight.SemiBold, color = c.textPrimary) }
            text?.let { Text(it, style = SetupBody, color = if (title == null) c.textPrimary else c.textSecondary) }
            details.forEach { Text(it, style = SetupSmall, color = c.textSecondary) }
        }
    }
}

/** Something is being done, and what. */
@Composable
internal fun SetupWorking(text: String) {
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OmSpinner(Modifier.size(20.dp), color = OmTheme.colors.accent, strokeWidth = 2.dp)
        Text(text, style = SetupBody, color = OmTheme.colors.textSecondary)
    }
}

/** Explains a choice above its options. */
@Composable
internal fun SetupLead(text: String) {
    Text(text, style = SetupBody, color = OmTheme.colors.textSecondary, modifier = Modifier.fillMaxWidth())
}

/** The source's own title and instructions above a step. */
@Composable
internal fun SetupHeading(title: String?, instructions: String? = null) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (!title.isNullOrEmpty()) {
            Text(title, fontSize = 17.sp, lineHeight = 23.sp, fontWeight = FontWeight.SemiBold, color = c.textPrimary, modifier = Modifier.semantics { heading() })
        }
        if (!instructions.isNullOrEmpty()) MarkdownText(instructions, color = c.textPrimary, style = SetupBody)
    }
}

/** The picture for a kind of device. */
internal fun deviceIcon(kind: String): ImageVector =
    if (kind == "ios" || kind == "android") Icons.Outlined.PhoneAndroid else Icons.Outlined.Computer

/** One option to go on with. */
@Composable
internal fun SetupOptionRow(title: String, icon: ImageVector = Icons.Outlined.Computer, onClick: () -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.large))
            .background(c.bgSecondary)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 52.dp)
            .padding(OmSpacing.md),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = c.accent, modifier = Modifier.size(22.dp))
        Text(title, style = SetupBody, color = c.textPrimary, modifier = Modifier.weight(1f))
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = c.textMuted)
    }
}

/** Something that can be opened out in place. */
@Composable
internal fun SetupDisclosure(title: String, expanded: Boolean, onToggle: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onToggle).heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, style = SetupBody, fontWeight = FontWeight.Medium, color = c.textPrimary, modifier = Modifier.weight(1f))
            Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null, tint = c.accent)
        }
        if (expanded) content()
    }
}

/** A quiet action under the main ones. */
@Composable
internal fun SetupQuietButton(label: String, enabled: Boolean = true, color: Color = OmTheme.colors.accent, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth()) { Text(label, color = color) }
}

/** What is wrong with the value above it. */
@Composable
internal fun SetupProblem(text: String) {
    Text(text, style = SetupSmall, color = OmTheme.colors.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
}

/** A labelled text box for something typed exactly: a code, a path, a key. */
@Composable
internal fun SetupTextInput(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    placeholder: String? = null,
    isSecret: Boolean = false,
    problem: String? = null,
    showsLabel: Boolean = true,
    onSend: (() -> Unit)? = null,
) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (showsLabel) Text(label, style = SetupBody, fontWeight = FontWeight.Medium, color = c.textPrimary)
        OutlinedTextField(
            value = value,
            onValueChange = onChange,
            placeholder = placeholder?.takeIf { it.isNotEmpty() }?.let { { Text(it, color = c.textMuted) } },
            isError = problem != null,
            singleLine = true,
            visualTransformation = if (isSecret) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = if (isSecret) KeyboardType.Password else KeyboardType.Text,
                imeAction = if (onSend != null) ImeAction.Send else ImeAction.Default,
            ),
            keyboardActions = KeyboardActions(onSend = { onSend?.invoke() }),
            modifier = Modifier.fillMaxWidth().semantics {
                contentDescription = label
                problem?.let { error(it) }
            },
        )
        problem?.let { SetupProblem(it) }
    }
}

/** One value a source asks for, in a form or in a sign-in. */
@Composable
internal fun SetupFormField(field: SourceFormField, value: String, problem: String?, onChange: (String) -> Unit) {
    val label = if (field.required) "${field.label} *" else field.label
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (field.options.isEmpty()) {
            SetupTextInput(label, value, onChange, field.placeholder, isSecret = field.type == "secret", problem = problem)
        } else {
            Text(label, style = SetupBody, fontWeight = FontWeight.Medium, color = OmTheme.colors.textPrimary)
            OptionMenu(field, value, onChange)
            problem?.let { SetupProblem(it) }
        }
        val hint = field.help ?: if (field.type == "path") stringResource(R.string.add_source_path_hint) else null
        hint?.let { MarkdownText(it, color = OmTheme.colors.textSecondary, style = SetupSmall) }
    }
}

@Composable
private fun OptionMenu(field: SourceFormField, value: String, onChange: (String) -> Unit) {
    val c = OmTheme.colors
    var isOpen by remember { mutableStateOf(false) }
    val chosen = field.options.firstOrNull { it.value == value }
    val shape = RoundedCornerShape(OmRadius.medium)
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .border(1.dp, c.border, shape)
                .clickable(role = Role.DropdownList) { isOpen = true }
                .heightIn(min = 52.dp)
                .padding(horizontal = OmSpacing.md)
                .semantics { contentDescription = field.label },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                chosen?.label ?: field.placeholder ?: stringResource(R.string.add_source_choose_one),
                style = SetupBody,
                color = if (chosen == null) c.textMuted else c.textPrimary,
                modifier = Modifier.weight(1f),
            )
            Icon(Icons.Outlined.UnfoldMore, contentDescription = null, tint = c.textMuted)
        }
        DropdownMenu(expanded = isOpen, onDismissRequest = { isOpen = false }) {
            field.options.forEach { option ->
                DropdownMenuItem(text = { Text(option.label) }, onClick = { isOpen = false; onChange(option.value) })
            }
        }
    }
}
