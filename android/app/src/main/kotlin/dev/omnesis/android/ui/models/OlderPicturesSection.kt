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
import dev.omnesis.android.transport.dto.ResyncContentNote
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
    val enabled = asking == null
    GroupedRow(
        title = catalog.familyLabel(row.sourceId),
        caption = row.sourceId.substringAfter(':', "").takeIf { it.isNotBlank() && it != "local" },
        leading = { SourceIcon(catalog.iconModel(row.sourceId), size = RowIconSize) },
        iconOnTop = true,
        modifier = Modifier.testTag("models.olderPictures.${row.sourceId}"),
        extra = {
            val style = MaterialTheme.typography.bodySmall
            progressOf(row, state, number)?.let { Text(it, style = style, color = if (state == ContentPassState.FAILED) c.warning else c.textPrimary) }
            expectations(row, state, number).forEach { Text(it, style = style, color = c.textSecondary) }
            if (row.startable || row.stoppable) {
                TextButton(
                    onClick = { if (row.startable) onInclude(row.sourceId) else onStop(row.sourceId) },
                    enabled = enabled,
                    contentPadding = PaddingValues(0.dp),
                ) {
                    Text(
                        stringResource(
                            when {
                                row.stoppable -> R.string.older_pictures_stop
                                state == ContentPassState.OFFERED -> R.string.older_pictures_include
                                else -> R.string.access_action_try_again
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

/** Where the reading stands, or null before it was asked for. */
@Composable
private fun progressOf(row: OlderPictures, state: ContentPassState, number: NumberFormat): String? = when {
    row.paused && state.underWay -> stringResource(R.string.older_pictures_paused)
    state == ContentPassState.WAITING -> stringResource(R.string.older_pictures_waiting)
    state == ContentPassState.RUNNING ->
        pluralStringResource(R.plurals.older_pictures_running, row.seen, number.format(row.seen), number.format(row.added))
    state == ContentPassState.DONE -> pluralStringResource(R.plurals.older_pictures_done, row.added, number.format(row.added))
    state == ContentPassState.FAILED -> stringResource(R.string.older_pictures_failed)
    else -> null
}

/** What to know before starting. That the whole source is read is said while it is too, since it cannot be stopped. */
@Composable
private fun expectations(row: OlderPictures, state: ContentPassState, number: NumberFormat): List<String> = listOfNotNull(
    pluralStringResource(R.plurals.older_pictures_unreadable, row.failed, number.format(row.failed)).takeIf { row.startable && row.failed > 0 },
    stringResource(R.string.older_pictures_whole_source).takeIf { !row.narrow && (row.startable || state.underWay) },
    stringResource(R.string.older_pictures_may_miss).takeIf { row.startable && row.note == ResyncContentNote.MAY_MISS_EXPIRED },
    stringResource(R.string.older_pictures_may_miss_inline).takeIf { row.startable && row.note == ResyncContentNote.MAY_MISS_INLINE },
)
