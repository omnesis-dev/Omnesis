// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Laptop
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.NativeRuntimeStatus

private const val INSTALL_TOOLS_COMMAND = "xcode-select --install"

/** The model picker's tile for a model built into the gateway's Mac. */
@Composable
internal fun NativeRuntimeTile(runtime: NativeRuntimeStatus, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val c = OmTheme.colors
    Column(
        modifier
            .height(96.dp)
            .background(c.bgSecondary, RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(Icons.Outlined.Laptop, contentDescription = null, tint = c.textPrimary, modifier = Modifier.size(24.dp))
        Text(
            runtime.name,
            style = MaterialTheme.typography.bodyMedium,
            color = c.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            stringResource(if (runtime.available) R.string.models_native_built_in else R.string.models_native_needs_setup),
            style = MaterialTheme.typography.labelSmall,
            color = c.textMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** What the runtime does, then a button to use it, or what to set up on the Mac first. */
@Composable
internal fun NativeRuntimePane(
    runtime: NativeRuntimeStatus,
    busy: Boolean,
    onBack: () -> Unit,
    onUse: () -> Unit,
) {
    val c = OmTheme.colors
    Row(
        Modifier.clickable(onClick = onBack),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(
            Icons.AutoMirrored.Outlined.ArrowBack,
            contentDescription = null,
            tint = c.accent,
            modifier = Modifier.size(16.dp),
        )
        Text(
            stringResource(R.string.models_native_back),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
            color = c.accent,
        )
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Icon(Icons.Outlined.Laptop, contentDescription = null, tint = c.textPrimary, modifier = Modifier.size(24.dp))
        Text(runtime.name, style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
    }
    aboutText(runtime)?.let {
        Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
    }
    if (runtime.available) {
        Button(onClick = onUse, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.models_native_use, runtime.name))
        }
        return
    }
    Column(
        Modifier
            .fillMaxWidth()
            .background(c.warning.copy(alpha = 0.10f), RoundedCornerShape(12.dp))
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Text(setupText(runtime), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        if (runtime.issue == "tools-missing") {
            SelectionContainer {
                Text(
                    INSTALL_TOOLS_COMMAND,
                    style = MaterialTheme.typography.bodyMedium,
                    fontFamily = FontFamily.Monospace,
                    color = c.textPrimary,
                )
            }
        }
    }
}

@Composable
private fun aboutText(runtime: NativeRuntimeStatus): String? = when (runtime.id) {
    "apple-vision" -> stringResource(R.string.models_native_about_vision)
    "apple-speech" -> stringResource(R.string.models_native_about_speech)
    else -> null
}

@Composable
private fun setupText(runtime: NativeRuntimeStatus): String = when (runtime.issue) {
    "macos-too-old" -> stringResource(R.string.models_native_macos_too_old, runtime.name)
    "tools-missing" -> stringResource(R.string.models_native_tools_missing, runtime.name)
    "tools-too-old" -> stringResource(R.string.models_native_tools_too_old, runtime.name)
    else -> runtime.reason ?: stringResource(R.string.models_native_cannot_run, runtime.name)
}
