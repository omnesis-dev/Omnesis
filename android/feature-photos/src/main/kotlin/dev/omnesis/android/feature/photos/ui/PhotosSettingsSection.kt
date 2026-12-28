// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.designsystem.components.AuthoritativeSyncStatus
import dev.omnesis.android.designsystem.components.MembershipRefusalNotice
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.components.sourceSyncStatusSummary
import dev.omnesis.android.setup.notices.toNoticeUi
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.feature.photos.PhotosAccess
import dev.omnesis.android.feature.photos.PhotosSyncCoordinator
import dev.omnesis.android.feature.photos.R
import dev.omnesis.android.feature.photos.setup.photosWhatsSent
import dev.omnesis.android.setup.ui.LocalOpenModels
import dev.omnesis.android.setup.ui.LocalOpenPhoneSetupStep
import dev.omnesis.android.setup.ui.SourceSettings
import dev.omnesis.android.setup.ui.openAppDetailsSettings
import kotlinx.coroutines.delay

/**
 * The "Photos" block of the app's Settings page. Disabled -> a set-up card
 * that opens the Photos phone setup page, where Android is asked for access;
 * enabled -> status + actions.
 */
@Composable
fun PhotosSettingsSection(vm: PhotosViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val openSetupStep = LocalOpenPhoneSetupStep.current
    val openModels = LocalOpenModels.current
    // Re-read the permission grant on every RESUME — the user may have just
    // returned from the system Settings app after granting/revoking it there.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.refresh() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val following = state.imageUnderstanding && (state.copiesEnabled || state.copiesDeletionPending)
    LaunchedEffect(lifecycle, following) {
        if (following) lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                delay(COPIES_REFRESH_MS)
                vm.refreshCopies()
            }
        }
    }

    val permanentlyDenied = !state.hasPermission && state.permissionPermanentlyDenied

    PhotosSettingsSectionContent(
        state = state,
        permanentlyDenied = permanentlyDenied,
        // Turning Photos on always goes through its setup page: the disclosure, then Android's prompt.
        onSetUp = { openSetupStep(PhotosSyncCoordinator.SOURCE_ID) },
        onSyncNow = vm::syncNow,
        onOpenAppSettings = { openAppDetailsSettings(context) },
        onDisable = vm::disable,
        copies = PhotoCopiesActions(turnOn = vm::turnOnCopies, turnOff = vm::turnOffCopies, openModels = openModels),
    )
}

/** How often a visible page re-reads how the small copies stand. */
private const val COPIES_REFRESH_MS = 15_000L

private const val HOW_IT_WORKS =
    "Screenshots and photos are analyzed on-device. Only extracted text and metadata reach your gateway, never images. " +
        "Place names may use your phone’s location service. The library processes gradually: screenshots, recent photos, then the rest."

/** Stateless body, split out so previews and screenshots can drive every state. */
@Composable
fun PhotosSettingsSectionContent(
    state: PhotosViewModel.UiState,
    onSetUp: () -> Unit,
    onSyncNow: () -> Unit,
    onOpenAppSettings: () -> Unit,
    onDisable: () -> Unit,
    permanentlyDenied: Boolean = false,
    showDetails: Boolean = false,
    copies: PhotoCopiesActions = PhotoCopiesActions(),
) {
    SourceSettings(
        title = "Photos", enabled = state.enabled,
        syncing = state.syncing,
        pass = state.pass,
        onEnable = onSetUp, onDisable = onDisable, onSync = onSyncNow,
        copy = photosWhatsSent(state.imageUnderstanding, copiesOn = state.copiesEnabled),
        howItWorks = if (state.imageUnderstanding) stringResource(R.string.photos_how_it_works) else HOW_IT_WORKS,
        showDetails = showDetails,
        stopNote = when {
            !state.imageUnderstanding -> null
            state.copiesEnabled -> stringResource(R.string.photos_copies_stop_note)
            state.copiesMayExist && !state.copiesDeletionPending -> stringResource(R.string.photos_copies_stop_note_off)
            else -> null
        },
        attention = state.membershipRefusal ?: state.membershipPending,
        status = { StatusRow(state) },
        controls = {
            state.membershipRefusal?.let { MembershipRefusalNotice(it) }
            state.membershipPending?.let { MembershipRefusalNotice(it) }
            if (state.enabled) {
                StatusCard(state, onOpenAppSettings)
            } else if (permanentlyDenied) {
                PermanentlyDeniedCard(onOpenAppSettings)
            }
            PhotoCopiesCard(state, copies)
        },
    )
}

@Composable
private fun PermanentlyDeniedCard(onOpenAppSettings: () -> Unit) {
    val c = OmTheme.colors
    val shape = RoundedCornerShape(OmRadius.large)
    Column(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Brush.linearGradient(listOf(c.warning.copy(alpha = 0.10f), c.bgSecondary)))
            .border(1.dp, c.warning.copy(alpha = 0.35f), shape)
            .clickable(onClick = onOpenAppSettings)
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = c.warning, modifier = Modifier.size(32.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    "Permission denied",
                    style = MaterialTheme.typography.bodyLarge.copy(fontSize = 16.sp),
                    fontWeight = FontWeight.SemiBold,
                    color = c.textPrimary,
                )
                Text(
                    "Android won't show the request again — grant it from system Settings instead.",
                    style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp),
                    color = c.textSecondary,
                )
            }
            Icon(
                Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                contentDescription = null,
                tint = c.textMuted,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

/** Permission remediation controls on the source management page. */
@Composable
private fun StatusCard(
    state: PhotosViewModel.UiState,
    onOpenAppSettings: () -> Unit,
) {
    if (!(state.access != PhotosAccess.FULL)) return
    val c = OmTheme.colors
    OmnesisCard(padding = OmSpacing.lg) {

        if (state.access != PhotosAccess.FULL) {
            ActionRow(if (state.access == PhotosAccess.LIMITED) "Choose more photos in Settings" else "Grant permission in Settings", c.accent, onOpenAppSettings)
        }
    }
}

@Composable
private fun StatusRow(state: PhotosViewModel.UiState) {
    val c = OmTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(vertical = OmSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        when {
            !state.hasPermission -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Photos permission not granted", c.warning)
            }
            state.access == PhotosAccess.LIMITED -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Selected photos only", c.warning)
            }
            state.syncing -> AuthoritativeSyncStatus(sourceSyncStatusSummary(state = "syncing"))
            state.lastResult is PhotosSyncCoordinator.SyncResult.Success -> {
                val n = state.lastResult.processed
                Icon(Icons.Outlined.CheckCircle, null, tint = c.success, modifier = Modifier.size(18.dp))
                StatusText(if (n == 0) "Synced · up to date" else "Synced · $n photo(s)", c.success)
            }
            state.lastResult is PhotosSyncCoordinator.SyncResult.NeedsAttention -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Needs attention: ${state.lastResult.message}", c.warning)
            }
            state.lastResult is PhotosSyncCoordinator.SyncResult.Failed -> {
                Icon(Icons.Outlined.ErrorOutline, null, tint = c.danger, modifier = Modifier.size(18.dp))
                StatusText("Sync failed: ${state.lastResult.message}", c.danger)
            }
            state.lastResult is PhotosSyncCoordinator.SyncResult.SourceRemoved -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Removed in Omnesis — re-enable to resume", c.warning)
            }
            state.lastResult is PhotosSyncCoordinator.SyncResult.SourcePaused -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText("Paused in Omnesis — resume it there", c.warning)
            }
            state.lastResult is PhotosSyncCoordinator.SyncResult.Skipped -> {
                Icon(Icons.Outlined.WarningAmber, null, tint = c.warning, modifier = Modifier.size(18.dp))
                StatusText(state.lastResult.reason, c.warning)
            }
            state.authoritativeStatus != null -> state.authoritativeStatus.let { status ->
                AuthoritativeSyncStatus(
                    sourceSyncStatusSummary(
                        state = status.state,
                        progressMessage = status.progress?.message,
                        lastSyncAt = status.lastSyncAt,
                    ),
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

private fun enabledState() = PhotosViewModel.UiState(
    enabled = true,
    access = PhotosAccess.FULL,
    hasPermission = true,
    syncing = false,
    lastResult = PhotosSyncCoordinator.SyncResult.Success(42),
)

@Preview(name = "Photos settings · disabled · light", showBackground = true)
@Composable
private fun PhotosSettingsDisabledLight() {
    OmnesisTheme(darkTheme = false) {
        PhotosSettingsSectionContent(PhotosViewModel.UiState(), {}, {}, {}, {})
    }
}

@Preview(name = "Photos settings · permanently denied · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun PhotosSettingsPermanentlyDeniedDark() {
    OmnesisTheme(darkTheme = true) {
        PhotosSettingsSectionContent(PhotosViewModel.UiState(), {}, {}, {}, {}, permanentlyDenied = true)
    }
}

@Preview(name = "Photos settings · enabled · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun PhotosSettingsEnabledDark() {
    OmnesisTheme(darkTheme = true) {
        PhotosSettingsSectionContent(enabledState(), {}, {}, {}, {})
    }
}

@Preview(name = "Photos settings · syncing · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun PhotosSettingsSyncingDark() {
    OmnesisTheme(darkTheme = true) {
        PhotosSettingsSectionContent(enabledState().copy(syncing = true), {}, {}, {}, {})
    }
}

@Preview(name = "Photos settings · permission revoked · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun PhotosSettingsNoPermissionDark() {
    OmnesisTheme(darkTheme = true) {
        PhotosSettingsSectionContent(enabledState().copy(access = PhotosAccess.DENIED, hasPermission = false), {}, {}, {}, {})
    }
}

@Preview(name = "Photos settings · error · dark", showBackground = true, backgroundColor = 0xFF0D1117)
@Composable
private fun PhotosSettingsErrorDark() {
    OmnesisTheme(darkTheme = true) {
        PhotosSettingsSectionContent(
            enabledState().copy(lastResult = PhotosSyncCoordinator.SyncResult.NeedsAttention("authentication failed")),
            {}, {}, {}, {},
        )
    }
}
