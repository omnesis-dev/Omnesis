// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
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
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSwitch
import dev.omnesis.android.ui.settings.gateway.ShareBar
import java.text.NumberFormat

/**
 * How far the model has got in describing the pictures the gateway keeps, on the image
 * descriptions model's page, and the ways to have it describe them again: all of them once it is
 * done, or the ones it failed on.
 */
@Composable
internal fun ImageCaptionsProgress(
    status: ImageCaptionsStatus,
    /** An answer is awaited, so nothing else can be asked for. */
    busy: Boolean,
    onRedescribe: () -> Unit,
    onRetryFailed: () -> Unit,
    onDescribeExisting: () -> Unit,
    modifier: Modifier = Modifier,
    /** Why the last of these was not done. */
    error: String? = null,
    /** What waits for the model, from a gateway that counts it; said as on every other model's page. */
    pending: ModelPending? = null,
) {
    val c = OmTheme.colors
    val number = NumberFormat.getIntegerInstance()
    val phase = status.phase
    val headline = when {
        phase == ImageCaptionsStatus.Phase.UNKNOWN -> return
        // A reason known here says what the owner must do; nothing goes on by itself until then.
        phase == ImageCaptionsStatus.Phase.UNAVAILABLE && modelReasonRes(status.reasonCode) != null ->
            stringResource(R.string.image_captions_stopped)
        phase == ImageCaptionsStatus.Phase.UNAVAILABLE -> stringResource(R.string.image_captions_unavailable)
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
            val stopped = phase == ImageCaptionsStatus.Phase.UNAVAILABLE
            val counted = pending?.waits == true
            if (stopped || !counted) {
                Text(headline, style = MaterialTheme.typography.bodyLarge, color = if (stopped) c.warning else c.textPrimary)
            }
            if (pending != null) {
                ModelPendingLines(
                    pending, stringResource(R.string.model_role_image_descriptions),
                    explained = stopped || !counted, goesOnSaid = stopped,
                )
            }
            if (phase == ImageCaptionsStatus.Phase.DESCRIBING && status.images > 0 && !counted) ShareBar(status.share)
            if (stopped) {
                if (status.images > 0 && !counted) {
                    Text(
                        pluralStringResource(R.plurals.image_captions_describing, status.total, number.format(status.described), number.format(status.total)),
                        style = MaterialTheme.typography.bodyMedium,
                        color = c.textPrimary,
                    )
                }
                modelReason(status.reason, status.reasonCode)?.let { Detail(it) }
            }
            if (status.again > 0) Detail(stringResource(R.string.image_captions_again_keeps))
            if (newOnly) Detail(stringResource(R.string.image_captions_new_only))
            if (status.nothing > 0) Detail(pluralStringResource(R.plurals.image_captions_nothing, status.nothing, number.format(status.nothing)))
            if (status.failed > 0) FailedPictures(status, busy, onRetryFailed)
            status.recipient?.takeIf { it.isNotBlank() && phase != ImageCaptionsStatus.Phase.OFF }?.let {
                Detail(stringResource(R.string.image_captions_recipient, it))
            }
            Detail(stringResource(R.string.image_captions_by_ai))
        }
        if (newOnly) {
            ActionRow(
                stringResource(R.string.image_captions_existing_toggle),
                caption = stringResource(R.string.image_captions_paid).takeIf { !status.recipient.isNullOrBlank() },
                enabled = !busy,
                modifier = Modifier.testTag("models.imageCaptions.describeExisting"),
                onClick = onDescribeExisting,
            )
        }
        if (phase == ImageCaptionsStatus.Phase.READY && status.images > 0) {
            ActionRow(
                stringResource(R.string.image_captions_again),
                enabled = !busy,
                modifier = Modifier.testTag("models.imageCaptions.again"),
            ) { asking = true }
        }
        error?.let { GroupedOutcome(it, failed = true, Modifier.padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md)) }
    }
    if (asking) DescribeAgainDialog(onConfirm = { asking = false; onRedescribe() }, onDismiss = { asking = false })
}

/** How many the model failed on, and, once it is done with the others, a way to have it try those again. */
@Composable
private fun FailedPictures(status: ImageCaptionsStatus, busy: Boolean, onRetry: () -> Unit) {
    val c = OmTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Column(Modifier.weight(1f)) {
            Detail(pluralStringResource(R.plurals.image_captions_failed, status.failed, NumberFormat.getIntegerInstance().format(status.failed)))
        }
        if (status.phase == ImageCaptionsStatus.Phase.READY && status.retriesFailed) {
            TextButton(
                onClick = onRetry,
                enabled = !busy,
                modifier = Modifier.testTag("models.imageCaptions.retryFailed"),
                contentPadding = PaddingValues(horizontal = OmSpacing.sm),
            ) { Text(stringResource(R.string.image_captions_retry_failed), color = if (busy) c.textMuted else c.accent) }
        }
    }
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
 * gateway's own machine, how many there are already and from where, and whether those are described too.
 */
@Composable
internal fun DescribeImagesDialog(
    model: String,
    recipient: String?,
    images: Int,
    describeExisting: Boolean,
    onConfirm: (describeExisting: Boolean) -> Unit,
    onDismiss: () -> Unit,
    /** The names of the sources the existing pictures come from; empty when the gateway does not say. */
    sources: List<String> = emptyList(),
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
                            Text(
                                pluralStringResource(
                                    R.plurals.image_captions_describe_existing, images, NumberFormat.getIntegerInstance().format(images),
                                ),
                                color = c.textPrimary,
                            )
                            if (sources.isNotEmpty()) {
                                Text(
                                    stringResource(R.string.image_captions_existing_sources, listed(sources)),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = c.textSecondary,
                                )
                            }
                            Text(stringResource(R.string.image_captions_existing_hint), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                            if (recipient != null) {
                                Text(stringResource(R.string.image_captions_paid), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
                            }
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
