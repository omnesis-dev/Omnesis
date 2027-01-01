// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import android.text.format.Formatter
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.ShareBar
import java.net.URI
import java.text.NumberFormat

/** The capability whose page carries [ImageSearchProgress]. */
internal const val IMAGE_EMBEDDER_ROLE = "image-embedder"

/**
 * How far the gateway has got in making its small copies searchable, on the
 * image search model's page: how many it keeps, what the model could not read,
 * who else receives them and the room they take. Work that waits is said as on
 * every other model's page when the gateway counts it ([pending]).
 */
@Composable
internal fun ImageSearchProgress(
    status: ImageSearchStatus,
    offersOlder: Boolean = false,
    modifier: Modifier = Modifier,
    pending: ModelPending? = null,
    /** Has the model read every small copy again; null where the gateway cannot. */
    onReadAgain: (() -> Unit)? = null,
    /** An answer about the small copies is awaited. */
    changing: Boolean = false,
    outcome: PictureModelsUi.CopiesOutcome? = null,
) {
    var asking by remember { mutableStateOf(false) }
    val c = OmTheme.colors
    val number = NumberFormat.getIntegerInstance()
    val headline = when {
        status.phase == ImageSearchStatus.Phase.UNKNOWN -> return
        status.phase == ImageSearchStatus.Phase.UNAVAILABLE ->
            modelReason(status.reason, status.reasonCode) ?: stringResource(R.string.image_search_unavailable)
        status.images == 0 -> stringResource(if (offersOlder) R.string.image_captions_none else R.string.image_search_no_copies)
        status.phase == ImageSearchStatus.Phase.OFF ->
            pluralStringResource(R.plurals.image_search_kept, status.images, number.format(status.images))
        status.phase == ImageSearchStatus.Phase.INDEXING ->
            pluralStringResource(R.plurals.image_search_indexing, status.images, number.format(status.embedded), number.format(status.images))
        else -> pluralStringResource(R.plurals.image_search_ready, status.embedded, number.format(status.embedded))
    }
    val reads = status.phase == ImageSearchStatus.Phase.INDEXING || status.phase == ImageSearchStatus.Phase.READY
    GroupedSection {
        GroupedContent(modifier.testTag("models.imageSearch")) {
            val stopped = status.phase == ImageSearchStatus.Phase.UNAVAILABLE
            val counted = pending?.waits == true
            if (stopped || !counted) {
                Text(headline, style = MaterialTheme.typography.bodyLarge, color = if (stopped) c.warning else c.textPrimary)
            }
            if (pending != null) {
                ModelPendingLines(
                    pending, stringResource(R.string.model_role_image_search),
                    explained = stopped || !counted, goesOnSaid = modelReasonRes(status.reasonCode) != null,
                )
            }
            if (status.phase == ImageSearchStatus.Phase.INDEXING && status.images > 0 && !counted) {
                ShareBar(status.embedded.toFloat() / status.images)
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
        if (onReadAgain != null && reads && status.images > 0) {
            ActionRow(stringResource(R.string.image_search_again), enabled = !changing, modifier = Modifier.testTag("models.imageSearch.again")) { asking = true }
        }
        val said = when (outcome) {
            PictureModelsUi.CopiesOutcome.ReadingAgain -> stringResource(R.string.image_search_again_started)
            is PictureModelsUi.CopiesOutcome.Failed -> outcome.text.takeIf { !outcome.deleting }
            else -> null
        }
        said?.let { CopiesOutcomeRow(it, failed = outcome is PictureModelsUi.CopiesOutcome.Failed) }
    }
    if (asking && onReadAgain != null) {
        Confirm(
            title = stringResource(R.string.image_search_again_title),
            text = listOfNotNull(
                stringResource(R.string.image_search_again_body),
                stringResource(R.string.image_captions_paid).takeIf { status.remote },
            ).joinToString("\n\n"),
            action = stringResource(R.string.image_search_again_confirm),
            danger = false,
            onDismiss = { asking = false },
            onConfirm = onReadAgain,
        )
    }
}

@Composable
internal fun CopiesOutcomeRow(text: String, failed: Boolean) =
    GroupedOutcome(text, failed, Modifier.padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md))

@Composable
internal fun Detail(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
}

/**
 * Who would receive the small copies if [option] were given them, by host or, for a
 * provider the gateway reaches without an address of its own, by name. Null when the
 * model runs on the gateway's own machine.
 */
internal fun imageCopiesRecipient(option: ModelManagement.PickerOption, overview: ModelsOverview): String? {
    when (option.providerId) {
        "local" -> return null
        "codex" -> return "Codex"
        "claude-code" -> return "Claude Code"
        "anthropic" -> return "Anthropic"
    }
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
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
                Text(stringResource(R.string.image_search_confirm_body, recipient), color = c.textSecondary)
                Text(stringResource(R.string.image_captions_paid), color = c.textSecondary)
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm) { Text(stringResource(R.string.image_search_confirm_action), color = c.accent) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.access_action_cancel), color = c.textSecondary) }
        },
    )
}
