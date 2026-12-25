// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.GroupedSheetBody
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.RowGroupScope
import dev.omnesis.android.ui.common.SheetConfirm

/**
 * Picks the device that starts, stops or takes over reading a source, and says what that does before it happens.
 */
@Composable
internal fun HostChangeSheet(
    change: HostChange,
    sourceName: String,
    admin: SourceAdminUi,
    onConfirm: (DeviceChoice) -> Unit,
    onDismiss: () -> Unit,
) = GroupedSheet(onDismiss) { HostChangeSheetBody(change, sourceName, admin, onConfirm, onDismiss) }

/** Nothing is picked on opening unless there is only one device to pick; previews and tests pass [initial]. */
@Composable
internal fun HostChangeSheetBody(
    change: HostChange,
    sourceName: String,
    admin: SourceAdminUi,
    onConfirm: (DeviceChoice) -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    initial: String? = null,
) {
    val devices = admin.candidates(change)
    var pickedId by rememberSaveable { mutableStateOf(initial ?: devices.singleOrNull()?.id) }
    val picked = devices.firstOrNull { it.id == pickedId }
    val consequence = picked?.let { consequence(LocalContext.current.resources, change, sourceName, admin, it) }
    val confirm = when (change) {
        HostChange.Join -> R.string.source_admin_join_confirm
        HostChange.Detach -> if (admin.detachDeletes) R.string.source_admin_detach_confirm_delete else R.string.source_admin_detach_confirm
        HostChange.Move -> R.string.source_admin_move_confirm
    }
    val question = when (change) {
        HostChange.Join -> R.string.source_admin_join_title
        HostChange.Detach -> R.string.source_admin_detach_title
        HostChange.Move -> R.string.source_admin_move_title
    }
    GroupedSheetBody(
        title = stringResource(change.menu),
        detail = if (devices.isEmpty()) stringResource(R.string.source_admin_join_empty) else stringResource(question, sourceName),
        cancelTitle = stringResource(R.string.source_admin_cancel),
        onCancel = onCancel,
        modifier = modifier,
        confirm = SheetConfirm(stringResource(confirm), danger = change == HostChange.Detach, enabled = picked != null) {
            picked?.let(onConfirm)
        }.takeIf { devices.isNotEmpty() },
    ) {
        RowGroup(footer = consequence?.text) { deviceChoices(devices, pickedId) { pickedId = it } }
        consequence?.details?.let { ConsequenceDetails(it) }
    }
}

/** One row per device, marking those that are not connected. */
internal fun RowGroupScope.deviceChoices(devices: List<DeviceChoice>, selectedId: String?, onSelect: (String) -> Unit) = devices.forEach { device ->
    choice(
        device.name,
        selected = device.id == selectedId,
        caption = if (device.offline) text(R.string.source_admin_device_offline) else null,
    ) { onSelect(device.id) }
}
