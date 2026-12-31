// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import android.text.format.Formatter
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.PictureCopies
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.RowIconSize
import dev.omnesis.android.ui.settings.gateway.Confirm
import java.text.NumberFormat

internal const val IMAGE_SEARCH_GUIDE_URL = "https://omnesis.dev/docs/experimental#image-search"

/** What image search needs, and how to get there from nothing. */
@Composable
internal fun ImageModelSteps() {
    val browser = LocalUriHandler.current
    val c = OmTheme.colors
    GroupedSection(modifier = Modifier.testTag("models.imageSearch.steps")) {
        GroupedContent {
            Text(stringResource(R.string.image_search_needs), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
            listOf(R.string.image_search_step_start, R.string.image_search_step_add, R.string.image_search_step_choose).forEachIndexed { index, step ->
                val line = "${index + 1}. ${stringResource(step)}"
                Text(line, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary)
            }
        }
        ActionRow(stringResource(R.string.image_search_show_how)) { runCatching { browser.openUri(IMAGE_SEARCH_GUIDE_URL) } }
    }
}

/** The small copies kept of each source's pictures, each with a way to delete them, after a question, where the gateway can. */
@Composable
internal fun PictureCopiesSection(pictures: PictureModelsUi, catalog: SourceCatalog, onDelete: (String) -> Unit) {
    val kept = pictures.copies.orEmpty().filter { it.images > 0 }
    val said = when (val outcome = pictures.copiesOutcome) {
        is PictureModelsUi.CopiesOutcome.Deleted ->
            pluralStringResource(R.plurals.picture_copies_deleted, outcome.count, NumberFormat.getIntegerInstance().format(outcome.count))
        is PictureModelsUi.CopiesOutcome.Failed -> outcome.text.takeIf { outcome.deleting }
        else -> null
    }
    if (kept.isEmpty() && said == null) return
    // The source whose copies would go, waiting for a yes.
    var deleting by remember { mutableStateOf<String?>(null) }
    GroupedSection(
        header = stringResource(R.string.picture_copies_title),
        footer = stringResource(R.string.picture_copies_about),
        modifier = Modifier.testTag("models.pictureCopies"),
    ) {
        kept.forEach { copies ->
            PictureCopiesRow(copies, catalog, enabled = !pictures.changingCopies, onDelete = { deleting = copies.sourceId }.takeIf { pictures.deletesCopies })
        }
        said?.let { CopiesOutcomeRow(it, failed = pictures.copiesOutcome is PictureModelsUi.CopiesOutcome.Failed) }
    }
    deleting?.let { sourceId ->
        Confirm(
            title = stringResource(R.string.picture_copies_delete_title, catalog.fullLabel(sourceId)),
            text = listOfNotNull(
                stringResource(
                    if (sourceId in pictures.sentByDevice) R.string.picture_copies_delete_body_device else R.string.picture_copies_delete_body,
                ),
                stringResource(R.string.picture_copies_keeps_descriptions).takeIf { pictures.captions != null },
            ).joinToString("\n\n"),
            action = stringResource(R.string.picture_copies_delete),
            onDismiss = { deleting = null },
        ) { onDelete(sourceId) }
    }
}

@Composable
private fun PictureCopiesRow(copies: PictureCopies, catalog: SourceCatalog, enabled: Boolean, onDelete: (() -> Unit)?) {
    val c = OmTheme.colors
    val count = pluralStringResource(R.plurals.picture_copies_count, copies.images, NumberFormat.getIntegerInstance().format(copies.images))
    val kept = "$count · ${Formatter.formatShortFileSize(LocalContext.current, copies.bytes)}"
    val whose = stringResource(R.string.picture_copies_delete_of, catalog.fullLabel(copies.sourceId))
    GroupedRow(
        title = catalog.familyLabel(copies.sourceId),
        caption = catalog.account(copies.sourceId),
        leading = { SourceIcon(catalog.iconModel(copies.sourceId), size = RowIconSize) },
        iconOnTop = true,
        modifier = Modifier.testTag("models.pictureCopies.${copies.sourceId}"),
        extra = {
            Detail(kept)
            if (onDelete != null) TextButton(
                onClick = onDelete,
                enabled = enabled,
                contentPadding = PaddingValues(),
                modifier = Modifier.testTag("models.pictureCopies.delete.${copies.sourceId}").semantics { contentDescription = whose },
            ) {
                Text(
                    stringResource(R.string.picture_copies_delete),
                    modifier = Modifier.widthIn(min = ButtonDefaults.MinWidth),
                    color = if (enabled) c.danger else c.textMuted,
                )
            }
        },
    )
}
