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
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.ResyncOffer
import dev.omnesis.android.transport.dto.ResyncMode

/** What a Resync sheet can act on: always the whole source, and one device where [modes] is not empty. */
internal data class ResyncMembers(val devices: List<DeviceChoice> = emptyList(), val modes: List<ResyncMode> = emptyList()) {
    val offered: Boolean get() = devices.isNotEmpty() && modes.isNotEmpty()
}

/**
 * The Resync sheet of a source: what to resync where one device can be read again on its own, and
 * how — in place or from scratch — with what each does in plain words. In place is selected on opening, so confirming without choosing
 * anything deletes nothing; the confirm button turns red only while from scratch is selected.
 * iOS draws the same sheet and the portal the same dialog, in the same words.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ResyncSheet(
    sourceName: String,
    offer: ResyncOffer.Choice,
    brainNote: Boolean,
    onConfirm: (ResyncMode, deviceId: String?) -> Unit,
    onDismiss: () -> Unit,
    members: ResyncMembers = ResyncMembers(),
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = OmTheme.colors.bgPrimary,
    ) {
        ResyncSheetBody(sourceName, offer, brainNote, onConfirm = onConfirm, onCancel = onDismiss, members = members)
    }
}

/**
 * The sheet's content. [initialMode] and [initialDeviceId] open it on something other than the
 * whole source in its default mode; previews and screenshots use them to show each selection.
 */
@Composable
internal fun ResyncSheetBody(
    sourceName: String,
    offer: ResyncOffer.Choice,
    brainNote: Boolean,
    onConfirm: (ResyncMode, deviceId: String?) -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    initialMode: ResyncMode = offer.defaultMode,
    members: ResyncMembers = ResyncMembers(),
    initialDeviceId: String? = null,
) {
    val c = OmTheme.colors
    var picked by rememberSaveable { mutableStateOf(initialMode) }
    var deviceId by rememberSaveable { mutableStateOf(initialDeviceId) }
    val device = members.devices.firstOrNull { it.id == deviceId }.takeIf { members.offered }
    val modes = if (device == null) offer.modes else members.modes
    val mode = picked.takeIf { it in modes } ?: modes.first()
    Column(
        modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OmSpacing.lg)
            .padding(bottom = OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(ResyncCopy.title(sourceName), style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
        if (members.offered) {
            GroupTitle(stringResource(R.string.source_admin_resync_what))
            val whole = "${stringResource(R.string.source_admin_whole_source)} · ${stringResource(R.string.source_admin_every_device)}"
            DeviceRadioGroup(listOf(DeviceChoice("", whole)) + members.devices, device?.id.orEmpty()) { id ->
                deviceId = id.ifEmpty { null }
            }
            GroupTitle(stringResource(R.string.source_admin_resync_how))
        }
        Column(Modifier.selectableGroup()) {
            modes.forEachIndexed { index, candidate ->
                if (index > 0) HorizontalDivider(color = c.borderLight)
                OptionRow(
                    option = resyncOption(candidate, sourceName, brainNote, device),
                    selected = candidate == mode,
                    onSelect = { picked = candidate },
                )
            }
        }
        val footnote = if (device != null && modes == listOf(ResyncMode.IN_PLACE)) {
            stringResource(R.string.source_admin_member_footnote)
        } else {
            ResyncCopy.footnote(modes)
        }
        footnote?.let { Text(it, fontSize = 13.sp, lineHeight = 18.sp, color = c.textMuted) }
        SheetActions(
            confirm = ResyncCopy.confirm(mode),
            destructive = mode == ResyncMode.FROM_SCRATCH,
            enabled = true,
            onConfirm = { onConfirm(mode, device?.id) },
            onCancel = onCancel,
        )
    }
}

/** The option for [mode], said about [device] alone when one is picked. */
@Composable
private fun resyncOption(mode: ResyncMode, sourceName: String, brainNote: Boolean, device: DeviceChoice?): ResyncOption {
    val option = ResyncCopy.option(mode, sourceName, brainNote)
    if (device == null) return option
    val body = when (mode) {
        ResyncMode.IN_PLACE -> R.string.source_admin_member_in_place
        ResyncMode.FROM_SCRATCH -> R.string.source_admin_member_from_scratch
    }
    return option.copy(body = stringResource(body, device.name, sourceName))
}

@Composable
private fun GroupTitle(text: String) {
    Text(text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = OmTheme.colors.textSecondary)
}

@Composable
private fun OptionRow(option: ResyncOption, selected: Boolean, onSelect: () -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .selectable(selected = selected, role = Role.RadioButton, onClick = onSelect)
            .padding(vertical = OmSpacing.md),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        verticalAlignment = Alignment.Top,
    ) {
        RadioButton(
            selected = selected,
            onClick = null,
            modifier = Modifier.size(24.dp),
            colors = RadioButtonDefaults.colors(selectedColor = c.accent, unselectedColor = c.textSecondary),
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(option.title, fontSize = 15.sp, fontWeight = FontWeight.Medium, color = c.textPrimary)
            Text(option.body, fontSize = 13.sp, lineHeight = 18.sp, color = c.textSecondary)
            option.note?.let { Text(it, fontSize = 13.sp, lineHeight = 18.sp, color = c.warning) }
        }
    }
}

@Preview(name = "Resync sheet · in place · dark")
@Composable
private fun ResyncSheetInPlaceDark() {
    OmnesisTheme(darkTheme = true) {
        ResyncSheetBody("Gmail", ResyncOffer.Choice(ResyncMode.entries), brainNote = false, onConfirm = { _, _ -> }, onCancel = {})
    }
}

@Preview(name = "Resync sheet · from scratch, Brain on · light")
@Composable
private fun ResyncSheetFromScratchBrainLight() {
    OmnesisTheme(darkTheme = false) {
        ResyncSheetBody(
            "Gmail", ResyncOffer.Choice(ResyncMode.entries), brainNote = true,
            onConfirm = { _, _ -> }, onCancel = {}, initialMode = ResyncMode.FROM_SCRATCH,
        )
    }
}
