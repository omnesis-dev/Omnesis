// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.phonesetup

import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.setup.ui.SetupBrandTint
import dev.omnesis.android.setup.ui.asSetupForeground
import dev.omnesis.android.setup.ui.setupPalette
import dev.omnesis.android.ui.common.GroupedRow

/**
 * Reopens the phone setup flow, and shows whether Android keeps Omnesis syncing in the background. Rows of the
 * group that lists the phone's sources.
 */
@Composable
internal fun PhoneSetupSettingsSection(
    summary: PhoneSetupSummary,
    setupReady: Boolean,
    backgroundSyncing: BackgroundSyncingState?,
    onOpenSetup: () -> Unit,
    onOpenBackgroundSettings: () -> Unit,
) {
    val c = OmTheme.colors
    if (backgroundSyncing != null) {
        val on = backgroundSyncing == BackgroundSyncingState.ON
        GroupedRow(
            "Background syncing",
            if (on) "On" else "Android may pause Omnesis when it goes unused",
            captionColor = if (on) c.success else c.warning,
            leading = { SetupGlyph(BackgroundSyncingSetupCopy.glyph, BackgroundSyncingSetupCopy.tint) },
            opensPage = true,
            onClick = onOpenBackgroundSettings,
        )
    }
    GroupedRow(
        stringResource(R.string.settings_phone_setup),
        stringResource(R.string.settings_phone_setup_sources, summary.on.toString(), summary.total.toString()),
        leading = { SetupGlyph(Icons.Outlined.Smartphone, SetupBrandTint) },
        enabled = setupReady,
        opensPage = true,
        modifier = Modifier.alpha(if (setupReady) 1f else 0.5f),
        onClick = onOpenSetup,
    )
}

@Composable
private fun SetupGlyph(icon: ImageVector, tint: Color) =
    Icon(icon, contentDescription = null, tint = tint.asSetupForeground(setupPalette), modifier = Modifier.size(22.dp))
