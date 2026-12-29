// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/** Where a reading stands, with a sign that it is at work while it is. */
@Composable
internal fun PassProgress(text: String, running: Boolean) {
    val c = OmTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (running) OmSpinner(Modifier.size(14.dp), color = c.accent, strokeWidth = 2.dp)
        Text(text, style = MaterialTheme.typography.bodySmall, color = c.textPrimary)
    }
}

/** That a reading stopped before its end: why, when the gateway says, and that [kept] stays. */
@Composable
internal fun PassStopped(reason: String?, kept: String) {
    val c = OmTheme.colors
    val style = MaterialTheme.typography.bodySmall
    if (reason.isNullOrBlank()) {
        Text(stringResource(R.string.older_pictures_failed), style = style, color = c.warning)
    } else {
        Text(stringResource(R.string.older_pictures_failed_reason, reason), style = style, color = c.warning)
        Text(kept, style = style, color = c.textSecondary)
    }
}
