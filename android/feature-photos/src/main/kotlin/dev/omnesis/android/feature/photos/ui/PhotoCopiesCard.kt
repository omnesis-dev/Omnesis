// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.feature.photos.PhotoCopyProgress
import dev.omnesis.android.feature.photos.PhotoCopyWait
import dev.omnesis.android.feature.photos.R
import dev.omnesis.android.transport.dto.ImageSearchStatus
import java.text.NumberFormat

/** What the user can do about small copies. */
data class PhotoCopiesActions(
    val turnOn: () -> Unit = {},
    /** Stop keeping small copies; true also deletes those the gateway has. */
    val turnOff: (delete: Boolean) -> Unit = {},
    /** Open the page where the image search model is chosen. */
    val openModels: () -> Unit = {},
)

private enum class CopiesQuestion { TURN_OFF, DELETE }

/**
 * "Find photos by what they show": whether small copies of the photos are kept
 * on the gateway, how many this phone has sent, and how far the gateway has got
 * in making them searchable. Absent on a gateway that takes no copies, unless
 * the setting is on or copies sent earlier may still be there.
 */
@Composable
internal fun PhotoCopiesCard(state: PhotosViewModel.UiState, actions: PhotoCopiesActions) {
    if (!state.copiesOffered && !state.copiesLeftBehind) return
    var asking by rememberSaveable { mutableStateOf<CopiesQuestion?>(null) }
    OmnesisCard(padding = OmSpacing.lg) {
        if (state.copiesOffered) CopiesToggle(state, onTurnOn = actions.turnOn, onTurnOff = { asking = CopiesQuestion.TURN_OFF })
        Column(
            Modifier.fillMaxWidth().padding(top = if (state.copiesOffered) OmSpacing.sm else 0.dp),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            if (state.copiesOffered) {
                Line(stringResource(R.string.photos_copies_explained))
                RecipientLine(state.imageSearch)
                if (state.copiesEnabled) {
                    PhoneProgress(state)
                    GatewayProgress(state, actions.openModels)
                } else {
                    BeforeTurningOn(state, actions.openModels)
                }
            }
            if (state.copiesLeftBehind) LeftBehind(state, onDelete = { asking = CopiesQuestion.DELETE })
        }
    }
    when (asking) {
        CopiesQuestion.TURN_OFF -> TurnOffCopiesDialog(
            keepsDescriptions = state.describesImages,
            onDelete = { asking = null; actions.turnOff(true) },
            onKeep = { asking = null; actions.turnOff(false) },
            onCancel = { asking = null },
        )
        CopiesQuestion.DELETE -> DeleteCopiesDialog(
            keepsDescriptions = state.describesImages,
            onDelete = { asking = null; actions.turnOff(true) },
            onCancel = { asking = null },
        )
        null -> Unit
    }
}

@Composable
private fun CopiesToggle(state: PhotosViewModel.UiState, onTurnOn: () -> Unit, onTurnOff: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .toggleable(value = state.copiesEnabled, enabled = !state.deletingCopies, role = Role.Switch) { on ->
                if (on) onTurnOn() else onTurnOff()
            }
            .testTag("photos.copies"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(
            stringResource(R.string.photos_copies_title),
            style = MaterialTheme.typography.bodyLarge,
            color = OmTheme.colors.textPrimary,
            modifier = Modifier.weight(1f),
        )
        // The row is the control, so the switch itself takes no taps of its own.
        Switch(checked = state.copiesEnabled, onCheckedChange = null, enabled = !state.deletingCopies)
    }
}

/** Who else receives the copies, said before the choice as well as after it. */
@Composable
private fun RecipientLine(status: ImageSearchStatus?) {
    val model = status?.model ?: return
    if (!status.remote) return
    val recipient = status.recipient
    Line(
        if (recipient != null) stringResource(R.string.photos_copies_remote_recipient, recipient, model)
        else stringResource(R.string.photos_copies_remote, model),
    )
}

/** While off: what turning it on costs. */
@Composable
private fun BeforeTurningOn(state: PhotosViewModel.UiState, openModels: () -> Unit) {
    Line(stringResource(R.string.photos_copies_cost))
    if (state.imageSearch?.phase == ImageSearchStatus.Phase.OFF) {
        LinkLine(stringResource(R.string.photos_copies_no_model_yet), OmTheme.colors.accent, openModels)
    }
}

/** What the gateway may still hold from before the setting went off. */
@Composable
private fun LeftBehind(state: PhotosViewModel.UiState, onDelete: () -> Unit) {
    val c = OmTheme.colors
    when {
        state.deletingCopies -> Line(stringResource(R.string.photos_copies_deleting))
        state.copiesDeletionPending -> Line(stringResource(R.string.photos_copies_deletion_pending), c.warning)
        else -> LinkLine(stringResource(R.string.photos_copies_delete_now), c.danger, onDelete)
    }
}

/** This phone's part: how many copies it has sent, and what the rest waits for. */
@Composable
private fun PhoneProgress(state: PhotosViewModel.UiState) {
    val c = OmTheme.colors
    val progress = state.copyProgress
    if (progress == null) {
        Line(stringResource(R.string.photos_copies_older_on_wifi))
    } else if (progress.sent < progress.total) {
        val number = NumberFormat.getIntegerInstance()
        Line(
            pluralStringResource(R.plurals.photos_copies_sent, progress.total, number.format(progress.sent), number.format(progress.total)),
            c.textPrimary,
        )
        LinearProgressIndicator(
            progress = { progress.sent.toFloat() / progress.total },
            color = c.accent,
            trackColor = c.bgTertiary,
            modifier = Modifier.fillMaxWidth(),
        )
    }
    waiting(state)?.let { Line(it, c.warning) }
}

@Composable
private fun waiting(state: PhotosViewModel.UiState): String? {
    if (state.gatewayReachable == false) return stringResource(R.string.photos_copies_wait_unreachable)
    val progress = state.copyProgress ?: return null
    if (progress.sent >= progress.total) return null
    return when (progress.wait) {
        // On Wi-Fi again: the next run is already asked for.
        PhotoCopyWait.WIFI -> if (state.onUnmeteredNetwork) null else stringResource(R.string.photos_copies_wait_wifi)
        PhotoCopyWait.STORAGE -> stringResource(R.string.photos_copies_wait_storage)
        PhotoCopyWait.BUSY -> stringResource(R.string.photos_copies_wait_busy)
        PhotoCopyWait.NOT_KEPT -> stringResource(R.string.photos_copies_wait_not_kept)
        // The gateway has answered since, or the line above would say it does not.
        PhotoCopyWait.UNREACHABLE, null -> null
    }
}

/** The gateway's part: how much of what it keeps, from every source, can be searched. */
@Composable
private fun GatewayProgress(state: PhotosViewModel.UiState, openModels: () -> Unit) {
    if (state.gatewayReachable == false) return
    val c = OmTheme.colors
    val status = state.imageSearch
    if (status == null) {
        if (state.gatewayReachable == true) Line(stringResource(R.string.photos_copies_unsupported), c.warning)
        return
    }
    val number = NumberFormat.getIntegerInstance()
    when (status.phase) {
        ImageSearchStatus.Phase.OFF -> LinkLine(stringResource(R.string.photos_copies_no_model), c.accent, openModels)
        ImageSearchStatus.Phase.INDEXING -> Line(
            pluralStringResource(R.plurals.photos_copies_indexing, status.images, number.format(status.embedded), number.format(status.images)),
        )
        ImageSearchStatus.Phase.READY -> if (status.embedded > 0) {
            Line(
                pluralStringResource(R.plurals.photos_copies_ready, status.embedded, number.format(status.embedded)),
                if (state.copyProgress.isComplete) c.success else c.textSecondary,
            )
        }
        ImageSearchStatus.Phase.UNAVAILABLE ->
            Line(status.reason?.takeIf { it.isNotBlank() } ?: stringResource(R.string.photos_copies_unavailable), c.warning)
        ImageSearchStatus.Phase.UNKNOWN -> Unit
    }
}

/** Every photo that can have a copy on the gateway has one, and there are some. */
private val PhotoCopyProgress?.isComplete: Boolean get() = this != null && sent > 0 && sent >= total

@Composable
private fun Line(text: String, color: Color = OmTheme.colors.textSecondary) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = color)
}

@Composable
private fun LinkLine(text: String, color: Color, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
    ) { Line(text, color) }
}

/** Asked when the setting goes off: the copies already on the gateway are the user's to keep or delete. */
@Composable
internal fun TurnOffCopiesDialog(keepsDescriptions: Boolean, onDelete: () -> Unit, onKeep: () -> Unit, onCancel: () -> Unit) {
    CopiesDialog(
        title = stringResource(R.string.photos_copies_delete_title),
        body = copiesDialogBody(R.string.photos_copies_delete_body, keepsDescriptions),
        onDelete = onDelete,
        onCancel = onCancel,
        onKeep = onKeep,
    )
}

/** Asked before copies kept from earlier are deleted, once the setting is off. */
@Composable
internal fun DeleteCopiesDialog(keepsDescriptions: Boolean, onDelete: () -> Unit, onCancel: () -> Unit) {
    CopiesDialog(
        title = stringResource(R.string.photos_copies_delete_now_title),
        body = copiesDialogBody(R.string.photos_copies_delete_now_body, keepsDescriptions),
        onDelete = onDelete,
        onCancel = onCancel,
    )
}

@Composable
private fun copiesDialogBody(@StringRes body: Int, keepsDescriptions: Boolean): String =
    stringResource(body) + if (keepsDescriptions) " " + stringResource(R.string.photos_copies_descriptions_stay) else ""

@Composable
private fun CopiesDialog(title: String, body: String, onDelete: () -> Unit, onCancel: () -> Unit, onKeep: (() -> Unit)? = null) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onCancel,
        containerColor = c.bgSecondary,
        title = { Text(title, color = c.textPrimary) },
        text = { Text(body, color = c.textSecondary) },
        confirmButton = {
            TextButton(onClick = onDelete) { Text(stringResource(R.string.photos_copies_delete), color = c.danger) }
        },
        dismissButton = {
            TextButton(onClick = onCancel) { Text(stringResource(R.string.photos_copies_cancel), color = c.textSecondary) }
            onKeep?.let { TextButton(onClick = it) { Text(stringResource(R.string.photos_copies_keep), color = c.accent) } }
        },
    )
}
