// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import android.icu.text.ListFormatter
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
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.ContentPassState
import dev.omnesis.android.transport.dto.OlderPictures
import dev.omnesis.android.transport.dto.ResyncContentNote
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.PassProgress
import dev.omnesis.android.ui.common.PassStopped
import dev.omnesis.android.ui.common.RowIconSize
import dev.omnesis.android.ui.settings.gateway.Confirm
import java.text.NumberFormat

/**
 * The sources holding pictures from before the gateway kept small copies, each with a button that
 * reads it again for them, after a question where all of it is read. Nothing starts by itself, and
 * nothing here deletes. With no source to list, only what the phones do by themselves is said.
 */
@Composable
internal fun OlderPicturesSection(
    /** Null on a gateway that cannot read a source again for its pictures. */
    older: List<OlderPictures>?,
    asking: String?,
    error: PictureModelsUi.OlderError?,
    catalog: SourceCatalog,
    onInclude: (String) -> Unit,
    onStop: (String) -> Unit,
    /** A model is there to search or describe what is fetched. */
    modelChosen: Boolean = true,
    /** The outside services that read what is fetched. */
    recipients: List<String> = emptyList(),
) {
    if (older == null) return
    val rows = older.filter { it.passState != null }
    val c = OmTheme.colors
    // A source that would be read whole, waiting for a yes.
    var readingWhole by remember { mutableStateOf<OlderPictures?>(null) }
    val include = { row: OlderPictures -> if (row.narrow) onInclude(row.sourceId) else readingWhole = row }
    val phones = stringResource(R.string.older_pictures_phones)
    GroupedSection(
        header = stringResource(R.string.older_pictures_title),
        footer = phones.takeIf { rows.isNotEmpty() },
        modifier = Modifier.testTag("models.olderPictures"),
    ) {
        GroupedContent {
            val said = if (rows.isEmpty()) {
                listOf(phones)
            } else {
                listOfNotNull(
                    stringResource(if (modelChosen) R.string.older_pictures_intro else R.string.older_pictures_intro_no_model),
                    stringResource(R.string.older_pictures_nothing_deleted),
                    if (recipients.isEmpty()) null else stringResource(R.string.older_pictures_sent, listed(recipients)),
                )
            }
            said.forEach { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
        }
        rows.forEach { row -> OlderPicturesRow(row, asking, error?.takeIf { it.sourceId == row.sourceId }?.text, catalog, include, onStop) }
    }
    readingWhole?.let { row ->
        Confirm(
            title = stringResource(R.string.older_whole_title, catalog.fullLabel(row.sourceId)),
            text = stringResource(R.string.older_whole_body),
            action = stringResource(R.string.older_whole_confirm),
            danger = false,
            onDismiss = { readingWhole = null },
        ) { onInclude(row.sourceId) }
    }
}

@Composable
private fun OlderPicturesRow(
    row: OlderPictures,
    asking: String?,
    error: String?,
    catalog: SourceCatalog,
    onInclude: (OlderPictures) -> Unit,
    onStop: (String) -> Unit,
) {
    val c = OmTheme.colors
    val state = row.passState ?: return
    val number = NumberFormat.getIntegerInstance()
    val enabled = asking == null
    GroupedRow(
        title = catalog.familyLabel(row.sourceId),
        caption = catalog.account(row.sourceId),
        leading = { SourceIcon(catalog.iconModel(row.sourceId), size = RowIconSize) },
        iconOnTop = true,
        modifier = Modifier.testTag("models.olderPictures.${row.sourceId}"),
        extra = {
            val style = MaterialTheme.typography.bodySmall
            if (state == ContentPassState.FAILED) PassStopped(row.reason, stringResource(R.string.older_pictures_kept))
            progressOf(row, state, number)?.let { PassProgress(it, running = state == ContentPassState.RUNNING && !row.paused) }
            expectations(row, state, number).forEach { Text(it, style = style, color = c.textSecondary) }
            if (row.startable || row.stoppable) {
                TextButton(
                    onClick = { if (row.startable) onInclude(row) else onStop(row.sourceId) },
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
            error?.let { GroupedOutcome(it, failed = true) }
        },
    )
}

/** [names] the way the reader's language joins a list, each once. */
@Composable
internal fun listed(names: List<String>): String =
    ListFormatter.getInstance(LocalConfiguration.current.locales[0]).format(names.distinct())

/** How far the reading has come, or null before it was asked for and when it stopped early. */
@Composable
private fun progressOf(row: OlderPictures, state: ContentPassState, number: NumberFormat): String? = when {
    row.paused && state.underWay -> stringResource(R.string.older_pictures_paused)
    state == ContentPassState.WAITING -> stringResource(R.string.older_pictures_waiting)
    state == ContentPassState.RUNNING ->
        pluralStringResource(R.plurals.older_pictures_running, row.seen, number.format(row.seen), number.format(row.added))
    state == ContentPassState.DONE -> pluralStringResource(R.plurals.older_pictures_done, row.added, number.format(row.added))
    else -> null
}

/** What to know before starting. That the whole source is read is said while it is too, with that it cannot be stopped. */
@Composable
private fun expectations(row: OlderPictures, state: ContentPassState, number: NumberFormat): List<String> = listOfNotNull(
    pluralStringResource(R.plurals.older_pictures_unreadable, row.missed, number.format(row.missed)).takeIf { !state.underWay && row.missed > 0 },
    pluralStringResource(R.plurals.older_pictures_gone, row.gone, number.format(row.gone)).takeIf { !state.underWay && row.gone > 0 },
    stringResource(R.string.older_pictures_whole_source).takeIf { !row.narrow && (row.startable || state.underWay) },
    stringResource(R.string.older_pictures_one_go).takeIf { !row.narrow && state.underWay },
    stringResource(R.string.older_pictures_may_miss).takeIf { row.startable && row.note == ResyncContentNote.MAY_MISS_EXPIRED },
    stringResource(R.string.older_pictures_may_miss_inline).takeIf { row.startable && row.note == ResyncContentNote.MAY_MISS_INLINE },
    stringResource(R.string.older_pictures_may_miss_cloud).takeIf { row.startable && row.note == ResyncContentNote.MAY_MISS_CLOUD_ONLY },
)
