// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.offset
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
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

/** The resyncs of a source's pictures or PDFs alone that are under way or stopped early, each with its Stop or Try again. */
@Composable
internal fun ContentPassGroup(
    detail: SourceDetailUi,
    enabled: Boolean,
    outcome: ActionOutcome?,
    onStop: (ResyncContent) -> Unit,
    onRetry: (ResyncContent) -> Unit,
) = RowGroup(outcome = outcome) {
    detail.contentPasses.forEach { (content, pass) ->
        row { ContentPassRow(detail, content, pass, enabled, { onStop(content) }, { onRetry(content) }) }
    }
}

@Composable
private fun ContentPassRow(
    detail: SourceDetailUi,
    content: ResyncContent,
    pass: ContentPass,
    enabled: Boolean,
    onStop: () -> Unit,
    onRetry: () -> Unit,
) {
    val number = NumberFormat.getIntegerInstance()
    val name = stringResource(content.label)
    val copy = content.passCopy
    val failed = pass.passState == ContentPassState.FAILED
    val whole = detail.readsWhole(content, pass)
    val running = pass.passState == ContentPassState.RUNNING && !detail.paused
    GroupedRow(
        if (whole && !failed) stringResource(copy.whole) else name,
        modifier = Modifier.testTag("source.contentPass.${content.wire}"),
        extra = {
            if (failed) {
                PassStopped(pass.reason, stringResource(copy.kept))
                if (pass.missed > 0) PassNote(pluralStringResource(copy.unread, pass.missed, number.format(pass.missed)))
                if (pass.gone > 0) PassNote(pluralStringResource(copy.gone, pass.gone, number.format(pass.gone)))
            } else {
                val progress = when {
                    detail.paused -> stringResource(R.string.older_pictures_paused)
                    running -> stringResource(R.string.content_pass_running, number.format(pass.seen), number.format(pass.added))
                    else -> stringResource(R.string.older_pictures_waiting)
                }
                PassProgress(progress, running)
                if (whole) PassNote(stringResource(R.string.older_pictures_one_go))
            }
        },
        trailing = when {
            failed -> ({ PassButton(R.string.access_action_try_again, stringResource(R.string.content_pass_again, name, detail.label), enabled, onRetry) })
            whole -> null
            else -> ({ PassButton(R.string.older_pictures_stop, stringResource(R.string.content_pass_stop, name, detail.label), enabled, onStop) })
        },
    )
}

@Composable
private fun PassNote(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)

@Composable
private fun PassButton(@StringRes word: Int, spoken: String, enabled: Boolean, onClick: () -> Unit) {
    val c = OmTheme.colors
    // The word ends where the other rows' values do.
    TextButton(onClick, Modifier.offset(x = 12.dp).semantics { contentDescription = spoken }, enabled) {
        Text(stringResource(word), color = if (enabled) c.accent else c.textMuted)
    }
}

private class PassCopy(@StringRes val whole: Int, @StringRes val kept: Int, @PluralsRes val unread: Int, @PluralsRes val gone: Int)

private val ResyncContent.passCopy: PassCopy
    get() = when (this) {
        ResyncContent.PICTURES ->
            PassCopy(R.string.content_pass_whole_pictures, R.string.older_pictures_kept, R.plurals.older_pictures_unreadable, R.plurals.older_pictures_gone)
        ResyncContent.PDFS ->
            PassCopy(R.string.content_pass_whole_pdfs, R.string.content_pass_pdfs_kept, R.plurals.content_pass_pdfs_unread, R.plurals.content_pass_pdfs_gone)
    }

/** Whether everything in the source is read for [pass]. It goes on to its end, and the gateway refuses to stop it. */
private fun SourceDetailUi.readsWhole(content: ResyncContent, pass: ContentPass): Boolean =
    pass.whole || resyncContents[content]?.narrow == false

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
