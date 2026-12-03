// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.setup.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.setup.SetupStepCopy

/** The source's static privacy disclosure, shared by Settings and setup previews. */
@Composable
fun SetupWhatsSentDisclosure(copy: SetupStepCopy, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    OmnesisCard(modifier = modifier, padding = OmSpacing.lg) {
        Text("What's sent", style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
        copy.disclosure?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary, modifier = Modifier.padding(top = OmSpacing.sm)) }
        copy.ledger?.let { SetupLedgerSections(it) }
    }
}
