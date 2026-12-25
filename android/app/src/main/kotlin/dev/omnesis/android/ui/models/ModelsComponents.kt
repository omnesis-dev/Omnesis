// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.clickable
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.designsystem.components.BackendBrandIcon
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.RowIconSize
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.Tone

/** How the last thing asked for went, at the top of what is on screen. A tap puts it away. */
@Composable
internal fun NoticeCard(text: String, ok: Boolean, onDismiss: () -> Unit) = GroupedSection {
    GroupedContent(Modifier.clickable(onClick = onDismiss)) { GroupedOutcome(text, failed = !ok) }
}

/** What the row above it did, or why it did not work. */
@Composable
internal fun RowOutcome(text: String, failed: Boolean, modifier: Modifier = Modifier) =
    GroupedContent(modifier, joined = true) { GroupedOutcome(text, failed) }

/** Something to know about the row above it. */
@Composable
internal fun JoinedNote(text: String, tone: Tone = Tone.PLAIN) = GroupedContent(joined = true) { Note(text, tone) }

/** The shield that follows the name of what a confidential backend serves, or nothing. */
internal fun shieldMark(confidential: Boolean): (@Composable () -> Unit)? =
    if (confidential) ({ ConfidentialShield(MaterialTheme.typography.bodyLarge) }) else null

/** A provider's logo at the start of a row. */
@Composable
internal fun RowBrand(key: String) = BackendBrandIcon(key.ifBlank { "http" }, size = RowIconSize)

/** A value typed into a form's group, with what is wrong with it, or else what it is for, under it. */
@Composable
internal fun FormField(
    label: String,
    value: String,
    placeholder: String = "",
    secret: Boolean = false,
    problem: String? = null,
    hint: String? = null,
    enabled: Boolean = true,
    keyboardType: KeyboardType = KeyboardType.Text,
    onChange: (String) -> Unit,
) = GroupedContent {
    GroupedTextField(
        label,
        value,
        onChange,
        placeholder = placeholder,
        secret = secret,
        enabled = enabled,
        problem = problem,
        keyboardType = keyboardType,
    )
    (problem ?: hint)?.let {
        val c = OmTheme.colors
        Text(it, style = MaterialTheme.typography.bodySmall, color = if (problem == null) c.textSecondary else c.danger)
    }
}
