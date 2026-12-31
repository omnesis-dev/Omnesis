// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.ResolvedAssignment
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.settings.gateway.ShareBar
import java.text.NumberFormat

/** The role whose files are read while their source syncs, so not all of them can be counted. */
private const val OCR_ROLE = "ocr"

/**
 * Follows [vm] while the page is on screen, and reads at once when a model is chosen or cleared or the
 * work on pictures starts or ends, so that a page never shows one model's status beside older numbers.
 */
@Composable
internal fun FollowModelPending(
    vm: ModelPendingViewModel,
    assignments: Map<String, ResolvedAssignment>?,
    imageSearch: ImageSearchStatus?,
    pictures: PictureModelsUi,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner, vm, assignments, imageSearch?.state, pictures.captions?.state, pictures.underWay) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { vm.follow() }
    }
}

/** Whether the model has work left, whether or not it can do it now. */
internal val ModelPending.waits: Boolean
    get() = phase == ModelPending.Phase.WORKING || phase == ModelPending.Phase.PAUSED

/** How much waits, or null when nothing does: "12 recordings waiting", and without a model "12 recordings waiting for a model". */
@Composable
internal fun modelPendingLine(pending: ModelPending): String? {
    val plural = when {
        pending.waits -> when (pending.counted) {
            ModelPending.Counted.DOCUMENT -> R.plurals.model_pending_documents
            ModelPending.Counted.PICTURE -> R.plurals.model_pending_pictures
            ModelPending.Counted.RECORDING -> R.plurals.model_pending_recordings
            ModelPending.Counted.FILE -> R.plurals.model_pending_files
            ModelPending.Counted.ITEM -> R.plurals.model_pending_items
        }
        pending.phase == ModelPending.Phase.OFF && pending.pending > 0 -> when (pending.counted) {
            ModelPending.Counted.DOCUMENT -> R.plurals.model_pending_documents_no_model
            ModelPending.Counted.PICTURE -> R.plurals.model_pending_pictures_no_model
            ModelPending.Counted.RECORDING -> R.plurals.model_pending_recordings_no_model
            ModelPending.Counted.FILE -> R.plurals.model_pending_files_no_model
            ModelPending.Counted.ITEM -> R.plurals.model_pending_items_no_model
        }
        else -> return null
    }
    return pluralStringResource(plural, pending.pending, NumberFormat.getIntegerInstance().format(pending.pending))
}

/** What waits for the model of a capability, as a group of its own on that capability's page. */
@Composable
internal fun ModelPendingSection(
    pending: ModelPending,
    title: String,
    /** The page says what the owner must do before the model can run. */
    needsOwner: Boolean = false,
) {
    val idle = pending.phase == ModelPending.Phase.IDLE
    if (!idle && modelPendingLine(pending) == null) return
    GroupedSection {
        GroupedContent(Modifier.testTag("models.pending")) {
            if (idle) {
                Text(stringResource(R.string.model_pending_nothing), style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary)
            } else {
                ModelPendingLines(pending, title, goesOnSaid = needsOwner)
            }
            if (pending.role == OCR_ROLE && pending.phase != ModelPending.Phase.OFF) Detail(stringResource(R.string.model_pending_ocr_note))
        }
    }
}

/**
 * How much waits, how far the model has got where there is a total, and that held-up work goes on by
 * itself. [title] names the capability to whoever hears the bar instead of seeing it.
 */
@Composable
internal fun ModelPendingLines(
    pending: ModelPending,
    title: String,
    /** A sentence above already says that the model needs attention. */
    explained: Boolean = false,
    /** The page says that the work goes on by itself, or what the owner must do first. */
    goesOnSaid: Boolean = false,
) {
    val c = OmTheme.colors
    val line = modelPendingLine(pending) ?: return
    val paused = pending.phase == ModelPending.Phase.PAUSED
    Text(
        line,
        style = if (explained) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge,
        color = if (paused && !explained) c.warning else c.textPrimary,
    )
    val total = pending.total
    val done = pending.done
    if (pending.waits && total != null && done != null) {
        val number = NumberFormat.getIntegerInstance()
        val progress = stringResource(R.string.model_pending_done, number.format(done), number.format(total))
        ShareBar(
            done.toFloat() / total,
            if (paused) c.warning else c.accent,
            Modifier.semantics { contentDescription = title; stateDescription = progress },
        )
        Detail(progress)
    }
    if (paused && !goesOnSaid) Detail(stringResource(R.string.model_pending_paused))
}
