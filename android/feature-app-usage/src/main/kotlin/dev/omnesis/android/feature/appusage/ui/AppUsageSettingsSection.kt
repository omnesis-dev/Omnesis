// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.appusage.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.components.MembershipRefusalNotice
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.feature.appusage.AppUsageSyncCoordinator
import dev.omnesis.android.designsystem.components.AuthoritativeSyncStatus
import dev.omnesis.android.designsystem.components.sourceSyncStatusSummary
import dev.omnesis.android.setup.notices.toNoticeUi
import dev.omnesis.android.feature.appusage.setup.AppUsageSetupCopy
import dev.omnesis.android.feature.appusage.setup.openUsageAccessSettings
import dev.omnesis.android.setup.ui.SourceSettings
import dev.omnesis.android.setup.ui.LocalOpenPhoneSetupStep

/**
 * The "App Usage" block of the app's Settings page. Disabled → an opt-in card
 * that opens App Usage's setup page, where the user agrees and is sent to the
 * system usage-access screen; enabled → status + actions.
 */
@Composable
fun AppUsageSettingsSection(vm: AppUsageViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val openSetupStep = LocalOpenPhoneSetupStep.current

    // Re-read the usage-access grant on every RESUME — the user may have just
    // returned from the system Settings app after granting/revoking it there.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.refresh() }

    AppUsageSettingsSectionContent(
        state = state,
        onSetUp = { openSetupStep(AppUsageSyncCoordinator.SOURCE_ID) },
        onSyncNow = vm::syncNow,
        onOpenSettings = { openUsageAccessSettings(context) },
        onDisable = vm::disable,
    )
}

/** Stateless body, split out so previews and screenshots can drive every state. */
@Composable
fun AppUsageSettingsSectionContent(
    state: AppUsageViewModel.UiState,
    onSetUp: () -> Unit,
    onSyncNow: () -> Unit,
    onOpenSettings: () -> Unit,
    onDisable: () -> Unit,
    showDetails: Boolean = false,
) {
    SourceSettings(
        title = "App Usage", enabled = state.enabled,
        syncing = state.syncing,
        pass = state.pass,
        onEnable = onSetUp, onDisable = onDisable, onSync = onSyncNow,
        copy = AppUsageSetupCopy, howItWorks = "Records how long you spend in each app and when you pick up your phone. Screen contents are never collected.", showDetails = showDetails,
        attention = state.membershipRefusal ?: state.membershipPending,
        status = { StatusRow(state) },
        controls = {
            state.membershipRefusal?.let { MembershipRefusalNotice(it) }
            state.membershipPending?.let { MembershipRefusalNotice(it) }
            if (state.enabled) StatusCard(state, onOpenSettings)
        },
    )
}

@Composable
private fun StatusCard(
    state: AppUsageViewModel.UiState,
    onOpenSettings: () -> Unit,
) {
    if (state.hasUsageAccess) return
    val c = OmTheme.colors
    OmnesisCard(padding = OmSpacing.lg) {

        if (!state.hasUsageAccess) {
            ActionRow("Grant usage access in Settings", c.accent, onOpenSettings)
        }
    }
}

@Composable
private fun StatusRow(state: AppUsageViewModel.UiState) {
    val c = OmTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(vertical = OmSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        when {
            !state.hasUsageAccess -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Usage access not granted", c.warning)
            }
            state.syncing -> AuthoritativeSyncStatus(sourceSyncStatusSummary(state = "syncing"))
            state.lastResult is AppUsageSyncCoordinator.SyncResult.Success -> {
                val n = state.lastResult.processed
                Icon(Icons.Outlined.CheckCircle, null, tint = c.success, modifier = Modifier.size(18.dp))
                StatusText(if (n == 0) "Synced · up to date" else "Synced · $n records", c.success)
            }
            state.lastResult is AppUsageSyncCoordinator.SyncResult.NeedsAttention -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Needs attention: ${state.lastResult.message}", c.warning)
            }
            state.lastResult is AppUsageSyncCoordinator.SyncResult.Failed -> {
                Icon(Icons.Outlined.ErrorOutline, null, tint = c.danger, modifier = Modifier.size(18.dp))
                StatusText("Sync failed: ${state.lastResult.message}", c.danger)
            }
            state.lastResult is AppUsageSyncCoordinator.SyncResult.SourceRemoved -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Removed in Omnesis — re-enable to resume", c.warning)
            }
            state.lastResult is AppUsageSyncCoordinator.SyncResult.SourcePaused -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Paused in Omnesis — resume it there", c.warning)
            }
            state.lastResult is AppUsageSyncCoordinator.SyncResult.Skipped -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText(state.lastResult.reason, c.warning)
            }
            state.authoritativeStatus != null -> state.authoritativeStatus.let { status ->
                AuthoritativeSyncStatus(
                    sourceSyncStatusSummary(status.state, progressMessage = status.progress?.message, lastSyncAt = status.lastSyncAt),
                    notices = status.displayNotices.toNoticeUi(),
                )
            }
            else -> {
                Icon(Icons.Outlined.CheckCircle, null, tint = c.success, modifier = Modifier.size(18.dp))
                StatusText("Ready to sync", c.textSecondary)
            }
        }
    }
}

@Composable
private fun StatusText(text: String, color: Color) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = color, maxLines = 2, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun RowDivider() {
    HorizontalDivider(
        modifier = Modifier.padding(vertical = OmSpacing.xs),
        thickness = 1.dp,
        color = OmTheme.colors.borderLight,
    )
}

@Composable
private fun ActionRow(label: String, tint: Color, onClick: () -> Unit) {
    Text(
        label,
        style = MaterialTheme.typography.bodyMedium,
        color = tint,
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = OmSpacing.xs),
    )
}

// --- previews ---

private fun enabledState() = AppUsageViewModel.UiState(
    enabled = true,
    hasUsageAccess = true,
    syncing = false,
    lastResult = AppUsageSyncCoordinator.SyncResult.Success(42),
)

@Preview(name = "App usage settings · disabled · light", showBackground = true)
@Composable
private fun AppUsageSettingsDisabledLight() {
    OmnesisTheme(darkTheme = false) {
        AppUsageSettingsSectionContent(AppUsageViewModel.UiState(), {}, {}, {}, {})
    }
}

@Preview(name = "App usage settings · enabled · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun AppUsageSettingsEnabledDark() {
    OmnesisTheme(darkTheme = true) {
        AppUsageSettingsSectionContent(enabledState(), {}, {}, {}, {})
    }
}

@Preview(name = "App usage settings · syncing · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun AppUsageSettingsSyncingDark() {
    OmnesisTheme(darkTheme = true) {
        AppUsageSettingsSectionContent(enabledState().copy(syncing = true), {}, {}, {}, {})
    }
}

@Preview(name = "App usage settings · access revoked · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun AppUsageSettingsNoAccessDark() {
    OmnesisTheme(darkTheme = true) {
        AppUsageSettingsSectionContent(enabledState().copy(hasUsageAccess = false), {}, {}, {}, {})
    }
}

@Preview(name = "App usage settings · error · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun AppUsageSettingsErrorDark() {
    OmnesisTheme(darkTheme = true) {
        AppUsageSettingsSectionContent(
            enabledState().copy(lastResult = AppUsageSyncCoordinator.SyncResult.NeedsAttention("authentication failed")),
            {}, {}, {}, {},
        )
    }
}
