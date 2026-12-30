// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import android.text.format.Formatter
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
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

/** The small copies kept of each source's pictures. */
@Composable
internal fun PictureCopiesSection(copies: List<PictureCopies>, catalog: SourceCatalog) {
    val kept = copies.filter { it.images > 0 }
    if (kept.isEmpty()) return
    GroupedSection(
        header = stringResource(R.string.picture_copies_title),
        footer = stringResource(R.string.picture_copies_about),
        modifier = Modifier.testTag("models.pictureCopies"),
    ) {
        kept.forEach { PictureCopiesRow(it, catalog) }
    }
}

@Composable
private fun PictureCopiesRow(copies: PictureCopies, catalog: SourceCatalog) {
    val count = pluralStringResource(R.plurals.picture_copies_count, copies.images, NumberFormat.getIntegerInstance().format(copies.images))
    val kept = "$count · ${Formatter.formatShortFileSize(LocalContext.current, copies.bytes)}"
    GroupedRow(
        title = catalog.familyLabel(copies.sourceId),
        caption = catalog.account(copies.sourceId),
        leading = { SourceIcon(catalog.iconModel(copies.sourceId), size = RowIconSize) },
        iconOnTop = true,
        modifier = Modifier.testTag("models.pictureCopies.${copies.sourceId}"),
        extra = { Detail(kept) },
    )
}
