// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.ContentPassState
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.RowIconSize
import java.text.NumberFormat

/**
 * The sources holding pictures from before the gateway kept small copies, each with a button that
 * reads it again for them. Nothing starts by itself, and nothing here deletes.
 */
@Composable
internal fun OlderPicturesSection(
    older: List<OlderPictures>,
    asking: String?,
    error: String?,
    catalog: SourceCatalog,
    onInclude: (String) -> Unit,
    onStop: (String) -> Unit,
) {
    val rows = older.filter { it.passState != null }
    if (rows.isEmpty()) return
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        GroupedSection(
            header = stringResource(R.string.older_pictures_title),
            footer = stringResource(R.string.older_pictures_nothing_deleted) + "\n\n" + stringResource(R.string.older_pictures_phones),
            modifier = Modifier.testTag("models.olderPictures"),
        ) {
            Text(
                stringResource(R.string.older_pictures_intro),
                Modifier.padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
                style = MaterialTheme.typography.bodyMedium,
                color = c.textSecondary,
            )
            rows.forEach { row -> OlderPicturesRow(row, asking, catalog, onInclude, onStop) }
        }
        error?.let { GroupedOutcome(it, failed = true, Modifier.padding(horizontal = OmSpacing.xs)) }
    }
}

@Composable
private fun OlderPicturesRow(
    row: OlderPictures,
    asking: String?,
    catalog: SourceCatalog,
    onInclude: (String) -> Unit,
    onStop: (String) -> Unit,
) {
    val c = OmTheme.colors
    val state = row.passState ?: return
    val number = NumberFormat.getIntegerInstance()
    val progress = when (state) {
        ContentPassState.OFFERED -> null
        ContentPassState.WAITING -> stringResource(R.string.older_pictures_waiting)
        ContentPassState.RUNNING -> pluralStringResource(R.plurals.older_pictures_running, row.seen, number.format(row.seen), number.format(row.added))
        ContentPassState.DONE -> pluralStringResource(R.plurals.older_pictures_done, row.added, number.format(row.added))
        ContentPassState.FAILED -> stringResource(R.string.older_pictures_failed)
    }
    val startable = state == ContentPassState.OFFERED || state == ContentPassState.FAILED
    val enabled = asking == null
    GroupedRow(
        title = catalog.familyLabel(row.sourceId),
        caption = row.sourceId.substringAfter(':', "").takeIf { it.isNotBlank() && it != "local" },
        leading = { SourceIcon(catalog.iconModel(row.sourceId), size = RowIconSize) },
        iconOnTop = true,
        modifier = Modifier.testTag("models.olderPictures.${row.sourceId}"),
        extra = {
            val style = MaterialTheme.typography.bodySmall
            progress?.let { Text(it, style = style, color = if (state == ContentPassState.FAILED) c.warning else c.textPrimary) }
            // What to expect is said before starting; while it runs the counts say enough.
            if (startable) {
                if (!row.narrow || row.note == OlderPictures.NOTE_WHOLE_SOURCE) {
                    Text(stringResource(R.string.older_pictures_whole_source), style = style, color = c.textSecondary)
                }
                if (row.note == OlderPictures.NOTE_MAY_MISS_EXPIRED) {
                    Text(stringResource(R.string.older_pictures_may_miss), style = style, color = c.textSecondary)
                }
            }
            if (startable || state.underWay) {
                TextButton(
                    onClick = { if (startable) onInclude(row.sourceId) else onStop(row.sourceId) },
                    enabled = enabled,
                    contentPadding = PaddingValues(0.dp),
                ) {
                    Text(
                        stringResource(
                            when (state) {
                                ContentPassState.OFFERED -> R.string.older_pictures_include
                                ContentPassState.FAILED -> R.string.access_action_try_again
                                else -> R.string.older_pictures_stop
                            },
                        ),
                        // As wide as the button gets at least, so a short word starts where the lines above do.
                        modifier = Modifier.widthIn(min = ButtonDefaults.MinWidth),
                        color = if (enabled) c.accent else c.textMuted,
                    )
                }
            }
        },
    )
}
