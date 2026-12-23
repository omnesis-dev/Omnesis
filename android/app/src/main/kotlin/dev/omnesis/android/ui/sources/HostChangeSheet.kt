// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/**
 * Picks the device that joins, leaves or takes over a source, and says what that does before it
 * happens. Nothing is picked on opening unless there is only one device to pick.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HostChangeSheet(
    change: HostChange,
    label: String,
    sourceId: String,
    admin: SourceAdminUi,
    onConfirm: (DeviceChoice) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = OmTheme.colors.bgPrimary,
    ) {
        HostChangeSheetBody(change, label, sourceId, admin, onConfirm, onDismiss)
    }
}

@Composable
internal fun HostChangeSheetBody(
    change: HostChange,
    label: String,
    sourceId: String,
    admin: SourceAdminUi,
    onConfirm: (DeviceChoice) -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    initial: String? = null,
) {
    val c = OmTheme.colors
    val devices = when (change) {
        HostChange.Join -> admin.join
        HostChange.Detach -> admin.members
        HostChange.Move -> admin.move
    }
    var pickedId by rememberSaveable { mutableStateOf(initial ?: devices.singleOrNull()?.id) }
    val picked = devices.firstOrNull { it.id == pickedId }
    Column(
        modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OmSpacing.lg)
            .padding(bottom = OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(
            stringResource(
                when (change) {
                    HostChange.Join -> R.string.source_admin_join_title
                    HostChange.Detach -> R.string.source_admin_detach_title
                    HostChange.Move -> R.string.source_admin_move_title
                },
                label,
            ),
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
        )
        if (devices.isEmpty()) {
            Text(stringResource(R.string.source_admin_join_empty), fontSize = 14.sp, color = c.textSecondary)
        } else {
            DeviceRadioGroup(devices, pickedId) { pickedId = it }
        }
        picked?.let {
            val res = LocalContext.current.resources
            Text(hostChangeBody(res, change, sourceId, admin, it), fontSize = 13.sp, lineHeight = 18.sp, color = c.textSecondary)
        }
        SheetActions(
            confirm = stringResource(
                when (change) {
                    HostChange.Join -> R.string.source_admin_join_confirm
                    HostChange.Detach ->
                        if (admin.detachDeletes) R.string.source_admin_detach_confirm_delete else R.string.source_admin_detach_confirm
                    HostChange.Move -> R.string.source_admin_move_confirm
                },
            ),
            destructive = change == HostChange.Detach,
            enabled = picked != null,
            onConfirm = { picked?.let(onConfirm) },
            onCancel = onCancel,
        )
    }
}

/** One radio row per device. */
@Composable
internal fun DeviceRadioGroup(devices: List<DeviceChoice>, selectedId: String?, onSelect: (String) -> Unit) {
    val c = OmTheme.colors
    Column(Modifier.selectableGroup()) {
        devices.forEachIndexed { index, device ->
            if (index > 0) HorizontalDivider(color = c.borderLight)
            Row(
                Modifier
                    .fillMaxWidth()
                    .selectable(selected = device.id == selectedId, role = Role.RadioButton) { onSelect(device.id) }
                    .padding(vertical = OmSpacing.md),
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(
                    selected = device.id == selectedId,
                    onClick = null,
                    modifier = Modifier.size(24.dp),
                    colors = RadioButtonDefaults.colors(selectedColor = c.accent, unselectedColor = c.textSecondary),
                )
                Text(device.name, fontSize = 15.sp, color = c.textPrimary)
            }
        }
    }
}

/** The cancel and confirm buttons closing a source's sheet. */
@Composable
internal fun SheetActions(
    confirm: String,
    destructive: Boolean,
    enabled: Boolean,
    onConfirm: () -> Unit,
    onCancel: () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().padding(top = OmSpacing.xs),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TextButton(onClick = onCancel) { Text(stringResource(R.string.source_admin_cancel), color = OmTheme.colors.accent) }
        Button(
            onClick = onConfirm,
            enabled = enabled,
            colors = ButtonDefaults.buttonColors(
                containerColor = if (destructive) scheme.error else scheme.primary,
                contentColor = if (destructive) scheme.onError else scheme.onPrimary,
            ),
        ) { Text(confirm) }
    }
}
