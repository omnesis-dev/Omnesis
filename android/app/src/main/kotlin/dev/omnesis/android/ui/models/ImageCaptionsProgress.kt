// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSwitch
import dev.omnesis.android.ui.settings.gateway.ShareBar
import java.text.NumberFormat

/**
 * How far the model has got in describing the pictures the gateway keeps, on the image
 * descriptions model's page, and the way to have it describe them all again.
 */
@Composable
internal fun ImageCaptionsProgress(
    status: ImageCaptionsStatus,
    /** An answer is awaited, so nothing else can be asked for. */
    busy: Boolean,
    onRedescribe: () -> Unit,
    onDescribeExisting: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val number = NumberFormat.getIntegerInstance()
    val phase = status.phase
    val headline = when {
        phase == ImageCaptionsStatus.Phase.UNKNOWN -> return
        phase == ImageCaptionsStatus.Phase.UNAVAILABLE ->
            status.reason?.takeIf { it.isNotBlank() } ?: stringResource(R.string.image_captions_unavailable)
        status.images == 0 -> stringResource(R.string.image_captions_none)
        phase == ImageCaptionsStatus.Phase.OFF ->
            pluralStringResource(R.plurals.image_captions_kept, status.images, number.format(status.images))
        // The earlier descriptions still serve, so counting the new ones as "described" would be untrue.
        phase == ImageCaptionsStatus.Phase.DESCRIBING && status.again > 0 ->
            stringResource(R.string.image_captions_again_progress, number.format(status.done), number.format(status.total))
        phase == ImageCaptionsStatus.Phase.DESCRIBING ->
            pluralStringResource(R.plurals.image_captions_describing, status.total, number.format(status.described), number.format(status.total))
        else -> pluralStringResource(R.plurals.image_captions_ready, status.described, number.format(status.described))
    }
    val newOnly = phase != ImageCaptionsStatus.Phase.OFF && !status.describeExisting
    var asking by remember { mutableStateOf(false) }
    GroupedSection(modifier = modifier) {
        GroupedContent(Modifier.testTag("models.imageCaptions")) {
            Text(
                headline,
                style = MaterialTheme.typography.bodyLarge,
                color = if (phase == ImageCaptionsStatus.Phase.UNAVAILABLE) c.warning else c.textPrimary,
            )
            if (phase == ImageCaptionsStatus.Phase.DESCRIBING && status.images > 0) ShareBar(status.share)
            if (status.again > 0) Detail(stringResource(R.string.image_captions_again_keeps))
            if (newOnly) Detail(stringResource(R.string.image_captions_new_only))
            if (status.nothing > 0) Detail(pluralStringResource(R.plurals.image_captions_nothing, status.nothing, number.format(status.nothing)))
            if (status.failed > 0) Detail(pluralStringResource(R.plurals.image_captions_failed, status.failed, number.format(status.failed)))
            status.recipient?.takeIf { it.isNotBlank() && phase != ImageCaptionsStatus.Phase.OFF }?.let {
                Detail(stringResource(R.string.image_captions_recipient, it))
            }
            Detail(stringResource(R.string.image_captions_by_ai))
        }
        if (newOnly) {
            ActionRow(
                stringResource(R.string.image_captions_existing_toggle),
                enabled = !busy,
                modifier = Modifier.testTag("models.imageCaptions.describeExisting"),
                onClick = onDescribeExisting,
            )
        }
        if (phase != ImageCaptionsStatus.Phase.OFF && status.images > 0) {
            ActionRow(
                stringResource(R.string.image_captions_again),
                enabled = !busy && phase != ImageCaptionsStatus.Phase.UNAVAILABLE,
                modifier = Modifier.testTag("models.imageCaptions.again"),
            ) { asking = true }
        }
    }
    if (asking) DescribeAgainDialog(onConfirm = { asking = false; onRedescribe() }, onDismiss = { asking = false })
}

@Composable
internal fun DescribeAgainDialog(onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(stringResource(R.string.image_captions_again_title), color = c.textPrimary) },
        text = { Text(stringResource(R.string.image_captions_again_body), color = c.textSecondary) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(stringResource(R.string.image_captions_again_confirm), color = c.accent) } },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.access_action_cancel), color = c.textSecondary) }
        },
    )
}

/**
 * Asked before any model is given the pictures to describe: who receives them when it is not the
 * gateway's own machine, how many there are already, and whether those are described too.
 */
@Composable
internal fun DescribeImagesDialog(
    model: String,
    recipient: String?,
    images: Int,
    describeExisting: Boolean,
    onConfirm: (describeExisting: Boolean) -> Unit,
    onDismiss: () -> Unit,
) {
    val c = OmTheme.colors
    var existing by remember { mutableStateOf(describeExisting) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = {
            Text(
                recipient?.let { stringResource(R.string.image_search_confirm_title, it) } ?: stringResource(R.string.image_captions_confirm_title, model),
                color = c.textPrimary,
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
                recipient?.let { Text(stringResource(R.string.image_captions_confirm_body, it), color = c.textSecondary) }
                Text(stringResource(R.string.image_captions_written) + " " + stringResource(R.string.image_captions_by_ai), color = c.textSecondary)
                if (images > 0) {
                    Text(
                        pluralStringResource(R.plurals.image_captions_existing, images, NumberFormat.getIntegerInstance().format(images)),
                        color = c.textPrimary,
                    )
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .toggleable(existing, role = Role.Switch) { existing = it }
                            .testTag("models.imageCaptions.existing"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(stringResource(R.string.image_captions_existing_toggle), color = c.textPrimary)
                            Text(stringResource(R.string.image_captions_existing_hint), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                        }
                        GroupedSwitch(existing)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(existing) }) {
                Text(stringResource(if (recipient != null) R.string.image_search_confirm_action else R.string.image_captions_use), color = c.accent)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.access_action_cancel), color = c.textSecondary) }
        },
    )
}
