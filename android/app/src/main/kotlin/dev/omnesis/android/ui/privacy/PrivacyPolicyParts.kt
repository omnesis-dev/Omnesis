// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/** The bar and page the policy screens share. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PolicyScaffold(
    title: String,
    onBack: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = stringResource(R.string.access_action_back),
                            tint = c.accent,
                        )
                    }
                },
                title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                actions = actions,
            )
        },
        content = content,
    )
}

/** The bar's text button; a spinner while its work is under way. */
@Composable
internal fun PolicyBarAction(label: String, enabled: Boolean = true, busy: Boolean = false, onClick: () -> Unit) {
    val c = OmTheme.colors
    if (busy) {
        CircularProgressIndicator(
            Modifier.padding(horizontal = OmSpacing.lg).size(20.dp),
            color = c.accent,
            strokeWidth = 2.dp,
        )
    } else {
        TextButton(onClick = onClick, enabled = enabled) {
            Text(label, color = if (enabled) c.accent else c.textMuted)
        }
    }
}

@Composable
internal fun PolicyParagraph(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = OmTheme.colors.textPrimary,
        modifier = modifier.fillMaxWidth(),
    )
}

@Composable
internal fun PolicyHint(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = OmTheme.colors.textSecondary,
        modifier = modifier.fillMaxWidth(),
    )
}

/** A tappable line of text, lined up with the text above it. */
@Composable
internal fun PolicyAction(label: String, enabled: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
    val c = OmTheme.colors
    Box(
        Modifier
            .heightIn(min = 48.dp)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.CenterStart,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelLarge,
            color = if (!enabled) c.textMuted else if (danger) c.danger else c.accent,
        )
    }
}

/** One of a few values, side by side. */
@Composable
internal fun <T> PolicyChoice(options: List<Pair<T, Int>>, selected: T, enabled: Boolean = true, onSelect: (T) -> Unit) {
    val c = OmTheme.colors
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        options.forEachIndexed { index, (value, label) ->
            SegmentedButton(
                selected = value == selected,
                onClick = { onSelect(value) },
                shape = SegmentedButtonDefaults.itemShape(index, options.size),
                enabled = enabled,
                colors = SegmentedButtonDefaults.colors(
                    activeContainerColor = c.bgSecondary,
                    activeContentColor = c.textPrimary,
                    activeBorderColor = c.border,
                    inactiveContainerColor = Color.Transparent,
                    inactiveContentColor = c.textSecondary,
                    inactiveBorderColor = c.border,
                ),
                icon = {},
            ) { Text(stringResource(label)) }
        }
    }
}

/** A question with a way out, or with [cancel] null something to acknowledge. */
@Composable
internal fun PolicyDialog(
    title: String,
    confirm: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    destructive: Boolean = false,
    confirmEnabled: Boolean = true,
    cancel: String? = stringResource(R.string.access_action_cancel),
    content: @Composable () -> Unit,
) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = content,
        confirmButton = {
            TextButton(onClick = onConfirm, enabled = confirmEnabled) {
                Text(
                    confirm,
                    color = when {
                        !confirmEnabled -> c.textMuted
                        destructive -> c.danger
                        else -> c.accent
                    },
                )
            }
        },
        dismissButton = cancel?.let { label -> { TextButton(onClick = onDismiss) { Text(label, color = c.accent) } } },
    )
}
