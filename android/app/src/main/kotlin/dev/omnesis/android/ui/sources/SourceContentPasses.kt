// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.foundation.layout.offset
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.ContentPass
import dev.omnesis.android.transport.dto.ContentPassState
import dev.omnesis.android.transport.dto.ResyncContent
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.ui.common.ActionOutcome
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.PassProgress
import dev.omnesis.android.ui.common.PassStopped
import dev.omnesis.android.ui.common.RowGroup
import java.text.NumberFormat
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay

/** The resyncs of a source's pictures or PDFs alone that are under way or stopped early, each with its Stop. */
@Composable
internal fun ContentPassGroup(detail: SourceDetailUi, enabled: Boolean, outcome: ActionOutcome?, onStop: (ResyncContent) -> Unit) = RowGroup(outcome = outcome) {
    detail.contentPasses.forEach { (content, pass) ->
        row { ContentPassRow(detail, content, pass, enabled) { onStop(content) } }
    }
}

@Composable
private fun ContentPassRow(detail: SourceDetailUi, content: ResyncContent, pass: ContentPass, enabled: Boolean, onStop: () -> Unit) {
    val c = OmTheme.colors
    val number = NumberFormat.getIntegerInstance()
    val title = stringResource(content.label)
    val running = pass.passState == ContentPassState.RUNNING && !detail.paused
    val progress = when {
        detail.paused -> stringResource(R.string.older_pictures_paused)
        running -> stringResource(R.string.content_pass_running, number.format(pass.seen), number.format(pass.added))
        else -> stringResource(R.string.older_pictures_waiting)
    }
    GroupedRow(
        title,
        modifier = Modifier.testTag("source.contentPass.${content.wire}"),
        extra = {
            if (pass.passState == ContentPassState.FAILED) {
                val kept = if (content == ResyncContent.PICTURES) R.string.older_pictures_kept else R.string.content_pass_kept
                PassStopped(pass.reason, stringResource(kept))
            } else {
                PassProgress(progress, running)
            }
        },
        trailing = if (!detail.stops(content, pass)) null else ({
            val spoken = stringResource(R.string.content_pass_stop, title, detail.label)
            // The word ends where the other rows' values do.
            TextButton(onStop, Modifier.offset(x = 12.dp).semantics { contentDescription = spoken }, enabled) {
                Text(stringResource(R.string.older_pictures_stop), color = if (enabled) c.accent else c.textMuted)
            }
        }),
    )
}

/** Whether the gateway stops [pass] when asked. A source read as a whole goes on to its end. */
private fun SourceDetailUi.stops(content: ResyncContent, pass: ContentPass): Boolean =
    pass.passState?.underWay == true && !pass.whole && resyncContents[content]?.narrow != false

/**
 * Hands [show] what the listing says of [sourceId]'s content passes, now and then until cancelled. A
 * listing that cannot be read, or without the source, changes nothing.
 */
internal suspend fun followContentPasses(sourceId: String, listing: suspend () -> List<SourceRecord>, show: (List<ContentPass>) -> Unit) {
    while (true) {
        delay(CONTENT_PASS_POLL_MS)
        val source = try {
            listing().firstOrNull { it.id == sourceId }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
        source?.let { show(it.contentPasses) }
    }
}

private const val CONTENT_PASS_POLL_MS = 5_000L
