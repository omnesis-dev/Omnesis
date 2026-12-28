// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.sourcesetup.SourceFormField
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedMenu
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.NoteTone

internal val SetupBody = TextStyle(fontSize = 15.sp, lineHeight = 21.sp)
internal val SetupSmall = TextStyle(fontSize = 13.sp, lineHeight = 18.sp)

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

/** The icon of [offer] beside what the page is about, over the page's own text. */
@Composable
internal fun SourceHeading(offer: SourceOffer?, title: String, instructions: String? = null) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md), verticalAlignment = Alignment.CenterVertically) {
            offer?.let { OfferIcon(it, size = 36.dp) }
            Text(
                title,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
                modifier = Modifier.semantics { heading() },
            )
        }
        if (!instructions.isNullOrEmpty()) MarkdownText(instructions, color = c.textPrimary, style = SetupBody)
    }
}

/** The title and instructions of one step of a page. */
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

/** The question a choice answers. */
@Composable
internal fun SetupQuestion(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold,
        color = OmTheme.colors.textPrimary,
        modifier = Modifier.fillMaxWidth().semantics { heading() },
    )
}

/** The rarer part of a step, folded under one line. */
@Composable
internal fun SetupFold(title: String, expanded: Boolean, onToggle: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button, onClick = onToggle)
                .semantics { if (expanded) collapse { onToggle(); true } else expand { onToggle(); true } }
                .heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            Text(title, style = SetupBody, color = c.accent, modifier = Modifier.weight(1f))
            Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null, tint = c.textMuted)
        }
        if (expanded) content()
    }
}

/** A quiet action under the main ones. */
@Composable
internal fun SetupQuietButton(label: String, enabled: Boolean = true, color: Color = OmTheme.colors.accent, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(label, color = color) }
}

/** One value a source asks for, in a form or in a sign-in, as a row of a group. */
@Composable
internal fun SetupFormField(field: SourceFormField, value: String, problem: String?, onChange: (String) -> Unit) = GroupedContent {
    val label = if (field.required) "${field.label} *" else field.label
    if (field.options.isEmpty()) {
        GroupedTextField(label, value, onChange, placeholder = field.placeholder, secret = field.type == "secret", problem = problem)
    } else {
        val chosen = field.options.firstOrNull { it.value == value }?.label ?: field.placeholder ?: stringResource(R.string.add_source_choose_one)
        GroupedMenu(label, chosen, field.options.map { it.value to it.label }, onSelect = onChange)
    }
    problem?.let { GroupedOutcome(it, failed = true) }
    val hint = field.help ?: if (field.type == "path") stringResource(R.string.add_source_path_hint) else null
    hint?.let { MarkdownText(it, color = OmTheme.colors.textSecondary, style = SetupSmall) }
}
