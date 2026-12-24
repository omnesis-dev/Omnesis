// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.ModelsOverview
import java.net.URI
import java.text.NumberFormat

/** The capability whose page carries [ImageSearchProgress]. */
internal const val IMAGE_EMBEDDER_ROLE = "image-embedder"

/**
 * How far the gateway has got in making its small copies searchable, on the
 * image search model's page: how many it keeps, what the model could not read,
 * who else receives them and the room they take.
 */
@Composable
internal fun ImageSearchProgress(status: ImageSearchStatus, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    val number = NumberFormat.getIntegerInstance()
    val headline = when {
        status.phase == ImageSearchStatus.Phase.UNKNOWN -> return
        status.phase == ImageSearchStatus.Phase.UNAVAILABLE ->
            status.reason?.takeIf { it.isNotBlank() } ?: stringResource(R.string.image_search_unavailable)
        status.images == 0 -> stringResource(R.string.image_search_no_copies)
        status.phase == ImageSearchStatus.Phase.OFF ->
            pluralStringResource(R.plurals.image_search_kept, status.images, number.format(status.images))
        status.phase == ImageSearchStatus.Phase.INDEXING ->
            pluralStringResource(R.plurals.image_search_indexing, status.images, number.format(status.embedded), number.format(status.images))
        else -> pluralStringResource(R.plurals.image_search_ready, status.embedded, number.format(status.embedded))
    }
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.bgSecondary)
            .padding(OmSpacing.md)
            .testTag("models.imageSearch"),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Text(
            headline,
            style = MaterialTheme.typography.bodyMedium,
            color = if (status.phase == ImageSearchStatus.Phase.UNAVAILABLE) c.warning else c.textPrimary,
        )
        if (status.phase == ImageSearchStatus.Phase.INDEXING && status.images > 0) {
            LinearProgressIndicator(
                progress = { (status.embedded.toFloat() / status.images).coerceIn(0f, 1f) },
                color = c.accent,
                trackColor = c.bgTertiary,
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(2.dp)),
            )
        }
        if (status.servingPrevious) Detail(stringResource(R.string.image_search_previous_model))
        if (status.failed > 0) {
            Detail(pluralStringResource(R.plurals.image_search_failed, status.failed, number.format(status.failed)))
        }
        val model = status.model
        if (status.remote && model != null) {
            val recipient = status.recipient
            Detail(
                if (recipient != null) stringResource(R.string.image_search_remote_recipient, recipient, model)
                else stringResource(R.string.image_search_remote, model),
            )
        }
        if (status.bytes > 0) {
            Detail(stringResource(R.string.image_search_bytes, Formatter.formatShortFileSize(LocalContext.current, status.bytes)))
        }
    }
}

@Composable
private fun Detail(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
}

/**
 * The host that would receive the small copies if [option] served image search,
 * or null when it runs on the gateway's own machine.
 */
internal fun imageCopiesRecipient(option: ModelManagement.PickerOption, overview: ModelsOverview): String? {
    if (option.providerId == "local") return null
    val assigned = (option.apply as? ModelManagement.Apply.Assign)?.value ?: return null
    val backend = assigned.substringBefore('/')
    val url = overview.inference.backends[backend]?.url ?: return backend
    if (DecisionSetup.isOnHost(url)) return null
    return runCatching { URI(url.trim()).host }.getOrNull() ?: backend
}

/** Asked before a model outside the gateway's machine is given the small copies. */
@Composable
internal fun RemoteImageModelDialog(recipient: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(stringResource(R.string.image_search_confirm_title, recipient), color = c.textPrimary) },
        text = { Text(stringResource(R.string.image_search_confirm_body, recipient), color = c.textSecondary) },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(stringResource(R.string.image_search_confirm_action), color = c.accent) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.access_action_cancel), color = c.textSecondary) }
        },
    )
}
