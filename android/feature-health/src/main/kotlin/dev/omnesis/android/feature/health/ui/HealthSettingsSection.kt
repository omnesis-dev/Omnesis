// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.health.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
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
import dev.omnesis.android.designsystem.components.AuthoritativeSyncStatus
import dev.omnesis.android.designsystem.components.sourceSyncStatusSummary
import dev.omnesis.android.setup.notices.toNoticeUi
import dev.omnesis.android.feature.health.HealthCategory
import dev.omnesis.android.feature.health.HealthSyncCoordinator
import dev.omnesis.android.feature.health.di.HealthConnectAvailability
import dev.omnesis.android.feature.health.setup.HealthSetupCopy
import dev.omnesis.android.setup.ui.SourceSettings
import dev.omnesis.android.setup.ui.LocalOpenPhoneSetupStep

/**
 * The "Health Connect" block of the app's Settings page — the single health
 * touchpoint the app module renders. Disabled → an opt-in hero card opening
 * Health Connect's setup page; enabled → status + actions + per-category toggles.
 * Mirrors the iOS SettingsView's Apple Health card pair.
 */
@Composable
fun HealthSettingsSection(vm: HealthViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val openSetupStep = LocalOpenPhoneSetupStep.current

    // Re-read availability + grants every time the screen RESUMES — not just on first
    // composition. The user may have just returned from the Play Store (having installed or
    // updated Health Connect) or from the Health Connect permission UI; in both cases this
    // composition stays alive in the background, so a one-shot LaunchedEffect would never
    // re-check.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.refresh() }

    HealthSettingsSectionContent(
        state = state,
        // Turning Health Connect on always goes through its setup page: categories, the
        // disclosure, then Health Connect's consent.
        onSetUp = { openSetupStep(HealthSyncCoordinator.SOURCE_ID) },
        onSyncNow = vm::syncNow,
        // Re-prompt opens Health Connect's manage-permissions screen rather than
        // re-launching the permission contract: once the user has answered the
        // consent sheet, Health Connect silently ignores a contract re-launch, so
        // the settings screen is the only reliable way to (re-)grant. When the
        // provider isn't installed/updated there's nothing to grant yet — send
        // them to the Play Store. The ON_RESUME refresh re-reads grants on return.
        onRequestPermissions = {
            if (state.availability == HealthConnectAvailability.Available) {
                openHealthConnectPermissions(context)
            } else {
                openHealthConnectPlayStore(context)
            }
        },
        onToggleCategory = vm::toggleCategory,
        onDisable = vm::disable,
    )
}

/** Stateless body, split out so previews and screenshots can drive every state. */
@Composable
fun HealthSettingsSectionContent(
    state: HealthViewModel.UiState,
    onSetUp: () -> Unit,
    onSyncNow: () -> Unit,
    onRequestPermissions: () -> Unit,
    onToggleCategory: (HealthCategory, Boolean) -> Unit,
    onDisable: () -> Unit,
    showDetails: Boolean = false,
) {
    SourceSettings(
        title = "Health Connect", enabled = state.enabled,
        syncing = state.syncing,
        pass = state.pass,
        onEnable = onSetUp, onDisable = onDisable, onSync = onSyncNow,
        copy = HealthSetupCopy, howItWorks = "Disabled categories stop syncing even while Health Connect still allows access. Background sync runs hourly.", showDetails = showDetails,
        attention = state.membershipRefusal ?: state.membershipPending,
        status = { StatusRow(state) },
        controls = {
            state.membershipRefusal?.let { MembershipRefusalNotice(it) }
            state.membershipPending?.let { MembershipRefusalNotice(it) }
            if (state.enabled) {
                StatusCard(state, onRequestPermissions)
                CategoriesCard(state.enabledCategories, onToggleCategory)
            }
        },
    )
}

@Composable
private fun StatusCard(
    state: HealthViewModel.UiState,
    onRequestPermissions: () -> Unit,
) {
    val c = OmTheme.colors
    OmnesisCard(padding = OmSpacing.lg) {
        Row(
            Modifier.fillMaxWidth().padding(vertical = OmSpacing.xs),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text("Health data", style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
            Spacer(Modifier.width(OmSpacing.lg))
            Text(
                "${state.grantedTypePermissions} of ${state.totalTypePermissions} types",
                style = MaterialTheme.typography.bodyMedium,
                color = c.textPrimary,
            )
        }
        if (state.backgroundAccessSupported) {
            RowDivider()
            CapabilityRow("Background updates", state.backgroundAccessGranted)
        }
        if (state.historyAccessSupported) {
            RowDivider()
            CapabilityRow("Older history", state.historyAccessGranted)
        }
        if (state.availability == HealthConnectAvailability.Available) {
            RowDivider()
            ActionRow("Request permissions again", c.accent, onRequestPermissions)
        } else if (state.availability != HealthConnectAvailability.NotSupported) {
            RowDivider()
            ActionRow("Install or update Health Connect", c.accent, onRequestPermissions)
        }
    }
}

@Composable
private fun CapabilityRow(label: String, granted: Boolean) {
    Row(Modifier.fillMaxWidth().padding(vertical = OmSpacing.xs), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary)
        Text(if (granted) "Allowed" else "Needs attention", style = MaterialTheme.typography.bodyMedium, color = if (granted) OmTheme.colors.success else OmTheme.colors.warning)
    }
}

/**
 * Availability and the last sync outcome for the compact source summary.
 */
@Composable
private fun StatusRow(state: HealthViewModel.UiState) {
    val c = OmTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(vertical = OmSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        when {
            state.availability != HealthConnectAvailability.Available -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText(availabilityLabel(state.availability), c.warning)
            }
            state.grantedTypePermissions < state.totalTypePermissions ||
                (state.backgroundAccessSupported && !state.backgroundAccessGranted) ||
                (state.historyAccessSupported && !state.historyAccessGranted) -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Health permissions need attention", c.warning)
            }
            state.syncing -> AuthoritativeSyncStatus(sourceSyncStatusSummary(state = "syncing"))
            state.lastResult is HealthSyncCoordinator.SyncResult.Success -> {
                val n = state.lastResult.processed
                Icon(Icons.Outlined.CheckCircle, null, tint = c.success, modifier = Modifier.size(18.dp))
                StatusText(if (n == 0) "Synced · up to date" else "Synced · $n records", c.success)
            }
            state.lastResult is HealthSyncCoordinator.SyncResult.NeedsAttention -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Needs attention: ${state.lastResult.message}", c.warning)
            }
            state.lastResult is HealthSyncCoordinator.SyncResult.Failed -> {
                Icon(Icons.Outlined.ErrorOutline, null, tint = c.danger, modifier = Modifier.size(18.dp))
                StatusText("Sync failed: ${state.lastResult.message}", c.danger, maxLines = Int.MAX_VALUE)
            }
            state.lastResult is HealthSyncCoordinator.SyncResult.SourceRemoved -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Removed in Omnesis — re-enable to resume", c.warning)
            }
            state.lastResult is HealthSyncCoordinator.SyncResult.SourcePaused -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Paused in Omnesis — resume it there", c.warning)
            }
            state.lastResult is HealthSyncCoordinator.SyncResult.Skipped -> {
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
private fun StatusText(text: String, color: Color, maxLines: Int = 2) {
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = color,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
}

private fun availabilityLabel(availability: HealthConnectAvailability): String = when (availability) {
    HealthConnectAvailability.NotInstalled -> "Health Connect is not installed"
    HealthConnectAvailability.UpdateRequired -> "Health Connect needs an update"
    HealthConnectAvailability.NotSupported -> "Health Connect isn't supported on this device"
    HealthConnectAvailability.Available -> "Health Connect is available"
}

/** Per-category toggle rows, in catalog order. */
@Composable
private fun CategoriesCard(
    enabledCategories: Set<HealthCategory>,
    onToggleCategory: (HealthCategory, Boolean) -> Unit,
) {
    val c = OmTheme.colors
    OmnesisCard(padding = OmSpacing.lg) {
        healthCategoryUi.forEachIndexed { i, entry ->
            if (i > 0) RowDivider()
            // Fixed compact height + a scaled-down switch: the stock Switch's
            // 48dp touch-target would inflate every row well past the page's
            // grouped-card rhythm.
            Row(
                Modifier.fillMaxWidth().height(36.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
            ) {
                Icon(entry.icon, contentDescription = null, tint = c.accent, modifier = Modifier.size(20.dp))
                Text(
                    entry.title,
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textPrimary,
                    modifier = Modifier.weight(1f),
                )
                Switch(
                    checked = entry.category in enabledCategories,
                    onCheckedChange = { onToggleCategory(entry.category, it) },
                    modifier = Modifier.scale(0.78f),
                )
            }
        }
    }
}

/** Hairline separator between grouped card rows, echoing an iOS Form row divider. */
@Composable
private fun RowDivider() {
    HorizontalDivider(
        modifier = Modifier.padding(vertical = OmSpacing.xs),
        thickness = 1.dp,
        color = OmTheme.colors.borderLight,
    )
}

/** Tappable list row sized to the card's body rhythm (same as the Gateway card's rows). */
@Composable
private fun ActionRow(label: String, tint: Color, onClick: () -> Unit) {
    Text(
        label,
        style = MaterialTheme.typography.bodyMedium,
        color = tint,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = OmSpacing.xs),
    )
}

// --- previews ---

private fun enabledState() = HealthViewModel.UiState(
    availability = HealthConnectAvailability.Available,
    enabled = true,
    grantedPermissions = 24,
    syncing = false,
    lastResult = HealthSyncCoordinator.SyncResult.Success(1184),
)

@Preview(name = "Health settings · disabled · light", showBackground = true)
@Composable
private fun HealthSettingsDisabledLight() {
    OmnesisTheme(darkTheme = false) {
        HealthSettingsSectionContent(HealthViewModel.UiState(), {}, {}, {}, { _, _ -> }, {})
    }
}

@Preview(name = "Health settings · enabled · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun HealthSettingsEnabledDark() {
    OmnesisTheme(darkTheme = true) {
        HealthSettingsSectionContent(enabledState(), {}, {}, {}, { _, _ -> }, {})
    }
}

@Preview(name = "Health settings · syncing · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun HealthSettingsSyncingDark() {
    OmnesisTheme(darkTheme = true) {
        HealthSettingsSectionContent(enabledState().copy(syncing = true), {}, {}, {}, { _, _ -> }, {})
    }
}

@Preview(name = "Health settings · error · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun HealthSettingsErrorDark() {
    OmnesisTheme(darkTheme = true) {
        HealthSettingsSectionContent(
            enabledState().copy(
                lastResult = HealthSyncCoordinator.SyncResult.NeedsAttention("authentication failed"),
            ),
            {}, {}, {}, { _, _ -> }, {},
        )
    }
}
