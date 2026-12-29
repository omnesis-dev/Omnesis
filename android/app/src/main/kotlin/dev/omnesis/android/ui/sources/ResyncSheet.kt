// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.tooling.preview.Preview
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.ResyncOffer
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.ResyncContentNote
import dev.omnesis.android.transport.dto.ResyncContentOffer
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.GroupedSheetBody
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.SheetConfirm

/** What the owner chose on a Resync sheet. A [content] is only ever read again in place. */
data class ResyncRequest(val mode: ResyncMode, val deviceId: String? = null, val content: ResyncContent? = null)

/** What a Resync sheet can act on: always the whole source, and one device where [modes] is not empty. */
internal data class ResyncMembers(val devices: List<DeviceChoice> = emptyList(), val modes: List<ResyncMode> = emptyList()) {
    val offered: Boolean get() = devices.isNotEmpty() && modes.isNotEmpty()
}

/**
 * The Resync sheet of a source: what to resync where one device can be read again on its own, what to
 * read again where one kind of content can be read alone, and for everything also how — in place or
 * from scratch — with what the picked way does in plain words. In place is selected on opening, so
 * confirming without choosing anything deletes nothing; the confirm button turns red only while from scratch is selected.
 * iOS draws the same sheet and the portal the same dialog, in the same words.
 */
@Composable
internal fun ResyncSheet(
    sourceName: String,
    offer: ResyncOffer.Choice,
    brainNote: Boolean,
    onConfirm: (ResyncRequest) -> Unit,
    onDismiss: () -> Unit,
    members: ResyncMembers = ResyncMembers(),
    contents: Map<ResyncContent, ResyncContentOffer> = emptyMap(),
) = GroupedSheet(onDismiss) {
    ResyncSheetBody(sourceName, offer, brainNote, onConfirm = onConfirm, onCancel = onDismiss, members = members, contents = contents)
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
    onConfirm: (ResyncRequest) -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    initialMode: ResyncMode = offer.defaultMode,
    members: ResyncMembers = ResyncMembers(),
    initialDeviceId: String? = null,
    /** The kinds of content that can be read again alone. */
    contents: Map<ResyncContent, ResyncContentOffer> = emptyMap(),
    initialContent: ResyncContent? = null,
) {
    var picked by rememberSaveable { mutableStateOf(initialMode) }
    var deviceId by rememberSaveable { mutableStateOf(initialDeviceId) }
    val device = members.devices.firstOrNull { it.id == deviceId }.takeIf { members.offered }
    val modes = if (device == null) offer.modes else members.modes
    var pickedContent by rememberSaveable { mutableStateOf(initialContent) }
    val content = pickedContent.takeIf { it in contents && ResyncMode.IN_PLACE in modes }
    val mode = if (content != null) ResyncMode.IN_PLACE else picked.takeIf { it in modes } ?: modes.first()
    GroupedSheetBody(
        title = ResyncCopy.title(sourceName),
        cancelTitle = stringResource(R.string.source_admin_cancel),
        onCancel = onCancel,
        modifier = modifier,
        confirm = SheetConfirm(ResyncCopy.confirm(mode), danger = mode == ResyncMode.FROM_SCRATCH) { onConfirm(ResyncRequest(mode, device?.id, content)) },
    ) {
        if (members.offered) {
            RowGroup(header = stringResource(R.string.source_admin_resync_what)) {
                choice(
                    text(R.string.source_admin_whole_source),
                    selected = device == null,
                    caption = text(R.string.source_admin_every_device),
                ) { deviceId = null }
                deviceChoices(members.devices, device?.id) { deviceId = it }
            }
        }
        if (contents.isNotEmpty() && ResyncMode.IN_PLACE in modes) {
            RowGroup(
                header = stringResource(R.string.resync_read_again),
                footer = content?.let {
                    val expect = if (contents.getValue(it).narrow) R.string.older_pictures_nothing_deleted else R.string.older_whole_body
                    stringResource(it.body, sourceName) + " " + stringResource(expect)
                },
            ) {
                choice(text(R.string.resync_everything), selected = content == null) { pickedContent = null }
                contents.forEach { (kind, offer) ->
                    choice(text(kind.label), content == kind, offer.expectation?.let { text(it) }) {
                        pickedContent = kind
                        // Going back to everything afterwards starts from what deletes nothing.
                        picked = ResyncMode.IN_PLACE
                    }
                }
            }
        }
        if (content == null) HowToResync(sourceName, modes, mode, device, brainNote) { picked = it }
    }
}

/** In place or from scratch, with what the picked way does. */
@Composable
private fun HowToResync(
    sourceName: String,
    modes: List<ResyncMode>,
    mode: ResyncMode,
    device: DeviceChoice?,
    brainNote: Boolean,
    onPick: (ResyncMode) -> Unit,
) = Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
    val c = OmTheme.colors
    val option = resyncOption(mode, sourceName, brainNote, device)
    RowGroup(header = stringResource(R.string.source_admin_resync_how), footer = option.body) {
        modes.forEach { candidate ->
            choice(ResyncCopy.option(candidate, sourceName, brainNote).title, candidate == mode, text(candidate.summary)) { onPick(candidate) }
        }
    }
    option.note?.let { Text(it, Modifier.padding(horizontal = OmSpacing.xs), style = MaterialTheme.typography.bodySmall, color = c.warning) }
    val footnote = when {
        mode != ResyncMode.IN_PLACE -> null
        device != null && modes == listOf(ResyncMode.IN_PLACE) -> stringResource(R.string.source_admin_member_footnote)
        else -> ResyncCopy.footnote(modes)
    }
    footnote?.let {
        Text(it, Modifier.padding(horizontal = OmSpacing.xs), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
    }
}

/** What the mode does, in a few words under its name. */
private val ResyncMode.summary: Int
    get() = when (this) {
        ResyncMode.IN_PLACE -> R.string.source_admin_resync_in_place_summary
        ResyncMode.FROM_SCRATCH -> R.string.source_admin_resync_from_scratch_summary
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

internal val ResyncContent.label: Int
    get() = when (this) {
        ResyncContent.PICTURES -> R.string.resync_content_pictures
        ResyncContent.PDFS -> R.string.resync_content_pdfs
    }

private val ResyncContent.body: Int
    get() = when (this) {
        ResyncContent.PICTURES -> R.string.resync_content_pictures_body
        ResyncContent.PDFS -> R.string.resync_content_pdfs_body
    }

/** What to know before choosing it, or null. */
private val ResyncContentOffer.expectation: Int?
    get() = when {
        !narrow -> R.string.older_pictures_whole_source
        note == ResyncContentNote.MAY_MISS_EXPIRED -> R.string.resync_content_may_miss
        note == ResyncContentNote.MAY_MISS_INLINE -> R.string.older_pictures_may_miss_inline
        note == ResyncContentNote.MAY_MISS_CLOUD_ONLY -> R.string.older_pictures_may_miss_cloud
        else -> null
    }

@Preview(name = "Resync sheet · in place · dark")
@Composable
private fun ResyncSheetInPlaceDark() {
    OmnesisTheme(darkTheme = true) {
        ResyncSheetBody("Gmail", ResyncOffer.Choice(ResyncMode.entries), brainNote = false, onConfirm = {}, onCancel = {})
    }
}

@Preview(name = "Resync sheet · from scratch, Brain on · light")
@Composable
private fun ResyncSheetFromScratchBrainLight() {
    OmnesisTheme(darkTheme = false) {
        ResyncSheetBody(
            "Gmail", ResyncOffer.Choice(ResyncMode.entries), brainNote = true,
            onConfirm = {}, onCancel = {}, initialMode = ResyncMode.FROM_SCRATCH,
        )
    }
}
