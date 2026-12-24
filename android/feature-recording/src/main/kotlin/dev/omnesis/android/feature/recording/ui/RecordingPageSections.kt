// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.outlined.PauseCircleOutline
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.PlayCircleOutline
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.components.OmnesisPill
import dev.omnesis.android.designsystem.components.PersonAvatar
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.PillColors
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingPlayback
import dev.omnesis.android.transport.dto.RecordingChunk
import dev.omnesis.android.transport.dto.RecordingConversation
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingSuggestion

/** What the owner does on a recording's page besides saying who spoke. */
class RecordingPageActions(
    val onOpenTranscript: (documentId: String) -> Unit = {},
    val onUseTitle: (RecordingSuggestion, conversation: Int?) -> Unit = { _, _ -> },
    val onDismissSuggestion: (RecordingSuggestion) -> Unit = {},
    val onTogglePlay: () -> Unit = {},
    val onPlayChunk: (Int) -> Unit = {},
    val onSeek: (Long) -> Unit = {},
    val onSkip: (Long) -> Unit = {},
)

/** What the recording is and how far the gateway has got, on the page's own background. */
@Composable
internal fun RecordingHeader(recording: RecordingOverview, failure: RecordingText?) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    Column(Modifier.fillMaxWidth().padding(horizontal = OmSpacing.xs), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        Text(
            recording.title,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
            color = c.textPrimary,
            modifier = Modifier.semantics { heading() },
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            RecordingStatePill(recording.state)
            QuietText(listOfNotNull(recording.startedAt?.let(::recordingMoment), resources.recordingLength(recording.durationMs)).joinToString(" · "))
        }
        resources.recordingPartsSummary(recording)?.let { QuietText(it) }
        if (recording.reviewRequired) QuietText(stringResource(R.string.recording_paused_after_restore), warning = true)
        failure?.let { Text(it.resolved(), style = MaterialTheme.typography.bodyMedium, color = c.danger) }
    }
}

/** The transcript, and the title the calendar suggests, of the whole recording or of one [conversation] of it. */
internal fun RecordingGroupScope.recordingRows(
    documentId: String?,
    conversation: RecordingConversation?,
    page: RecordingPageUiState,
    actions: RecordingPageActions,
) {
    documentId?.let {
        row(IconSize) {
            GroupRow(
                Modifier.clickable(role = Role.Button) { actions.onOpenTranscript(it) }.testTag("recording-open-transcript"),
            ) {
                val c = OmTheme.colors
                Icon(Icons.AutoMirrored.Outlined.Notes, contentDescription = null, tint = c.accent, modifier = Modifier.size(IconSize))
                Text(
                    stringResource(R.string.recording_open_transcript),
                    style = MaterialTheme.typography.bodyLarge,
                    color = c.textPrimary,
                    modifier = Modifier.weight(1f),
                )
                Icon(Icons.Outlined.ChevronRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
            }
        }
    }
    page.title(conversation)?.let { suggestion -> row { TitleSuggestion(suggestion, conversation, page, actions) } }
}

@Composable
internal fun RecordingStatePill(state: String) {
    val c = OmTheme.colors
    val tone = when (state) {
        "recording" -> c.danger
        "transcribing" -> c.warning
        "done" -> c.success
        else -> c.textMuted
    }
    OmnesisPill(LocalContext.current.resources.recordingStateLabel(state), PillColors(tone.copy(alpha = 0.15f), tone))
}

@Composable
private fun TitleSuggestion(
    suggestion: RecordingSuggestion,
    conversation: RecordingConversation?,
    page: RecordingPageUiState,
    actions: RecordingPageActions,
) = Row(
    Modifier.fillMaxWidth().padding(start = OmSpacing.lg, end = OmSpacing.xs, top = OmSpacing.md),
    verticalAlignment = Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f)) {
        Text(
            stringResource(R.string.recording_calendar_title, suggestion.title.orEmpty()),
            style = MaterialTheme.typography.bodyMedium,
            color = OmTheme.colors.textSecondary,
        )
        // The negative offset lines the label up with the text above while keeping the full touch target.
        TextButton(
            onClick = { actions.onUseTitle(suggestion, conversation?.number) },
            enabled = !page.busy,
            modifier = Modifier.offset(x = -OmSpacing.md),
        ) { Text(stringResource(R.string.recording_use_title)) }
    }
    IconButton(onClick = { actions.onDismissSuggestion(suggestion) }, enabled = !page.busy) {
        Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.recording_dismiss), tint = OmTheme.colors.textMuted)
    }
}

/** Someone on the owner's calendar at the time, to take or to put away. */
@Composable
internal fun RecordingPersonSuggestion(
    suggestion: RecordingSuggestion,
    onAccept: () -> Unit,
    onDismiss: () -> Unit,
) {
    val c = OmTheme.colors
    Row(Modifier.padding(end = OmSpacing.xs), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier
                .weight(1f)
                .heightIn(min = 56.dp)
                .clickable(onClickLabel = stringResource(R.string.recording_names_them), onClick = onAccept)
                .padding(start = OmSpacing.lg),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            PersonAvatar(name = suggestion.name.orEmpty(), size = 36.dp)
            Column {
                Text(suggestion.name.orEmpty(), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
                suggestion.evidence?.let { QuietText(it) }
            }
        }
        IconButton(onClick = onDismiss) {
            Icon(
                Icons.Outlined.Close,
                contentDescription = stringResource(R.string.recording_dismiss_person, suggestion.name.orEmpty()),
                tint = c.textMuted,
            )
        }
    }
}

/** Plays the kept audio, with a scrubber over all of it. */
@Composable
internal fun RecordingPlayerCard(playback: RecordingPlayback, actions: RecordingPageActions, keptUntil: Long? = null) {
    val c = OmTheme.colors
    val duration = playback.timeline.duration
    // Where the thumb is while the owner drags it; nothing is played until it is let go.
    var scrubbing by remember { mutableStateOf<Float?>(null) }
    val shown = scrubbing?.toLong() ?: playback.position
    val place = recordingClock(playback.timeline.recordingOffset(shown))
    val label = stringResource(R.string.recording_position)
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Slider(
            value = shown.toFloat().coerceIn(0f, duration.toFloat()),
            onValueChange = { scrubbing = it },
            onValueChangeFinished = {
                scrubbing?.let { actions.onSeek(it.toLong()) }
                scrubbing = null
            },
            valueRange = 0f..duration.toFloat(),
            modifier = Modifier.semantics {
                contentDescription = label
                stateDescription = place
            },
        )
        Row {
            QuietText(recordingClock(shown), Modifier.weight(1f))
            QuietText(recordingClock(duration))
        }
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.lg, Alignment.CenterHorizontally),
        ) {
            SkipButton("−15", stringResource(R.string.recording_back_15)) { actions.onSkip(-SKIP_MS) }
            FilledIconButton(onClick = actions.onTogglePlay, modifier = Modifier.size(56.dp).testTag("recording-play")) {
                when (playback.phase) {
                    RecordingPlayback.Phase.LOADING -> OmSpinner(Modifier.size(22.dp), strokeWidth = 2.dp)
                    RecordingPlayback.Phase.PLAYING ->
                        Icon(Icons.Outlined.Pause, contentDescription = stringResource(R.string.recording_pause))
                    RecordingPlayback.Phase.STOPPED ->
                        Icon(Icons.Outlined.PlayArrow, contentDescription = stringResource(R.string.recording_play))
                }
            }
            SkipButton("+15", stringResource(R.string.recording_forward_15)) { actions.onSkip(SKIP_MS) }
        }
        keptUntil?.let { QuietText(stringResource(R.string.recording_audio_until, recordingMoment(it)), Modifier.padding(top = OmSpacing.sm)) }
        playbackFailure(playback.failure)?.let {
            Text(it.resolved(), style = MaterialTheme.typography.bodySmall, color = c.danger, modifier = Modifier.padding(top = OmSpacing.sm))
        }
    }
}

@Composable
private fun SkipButton(sign: String, label: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.widthIn(min = 56.dp).semantics { contentDescription = label }) {
        Text(sign, style = MaterialTheme.typography.titleMedium)
    }
}

private fun playbackFailure(failure: RecordingPlayback.Failure?): RecordingText? = when (failure) {
    null -> null
    RecordingPlayback.Failure.Gone -> RecordingText.Words(R.string.recording_audio_gone)
    RecordingPlayback.Failure.Unplayable -> RecordingText.Words(R.string.recording_audio_unplayable)
    is RecordingPlayback.Failure.NotLoaded -> recordingFailure(failure.cause, R.string.recording_audio_not_loaded)
}

/** The stretches of the recording that have no transcript. The rest needs nothing from the owner. */
@Composable
internal fun RecordingFailedParts(detail: RecordingDetail, playback: RecordingPlayback, onPlay: (Int) -> Unit, onPause: () -> Unit) {
    val failed = detail.chunks.filter { it.status == "failed" }
    RecordingGroup(stringResource(R.string.recording_parts_failed_title), stringResource(R.string.recording_parts_failed_note)) {
        failed.forEach { part -> row { FailedPart(part, detail.recording.startedAt, playback, onPlay, onPause) } }
    }
}

@Composable
private fun FailedPart(part: RecordingChunk, startedAt: Long?, playback: RecordingPlayback, onPlay: (Int) -> Unit, onPause: () -> Unit) {
    val c = OmTheme.colors
    val at = part.startedAt
    val offset = if (startedAt != null && at != null) recordingClock(at - startedAt) else "–"
    val current = playback.phase != RecordingPlayback.Phase.STOPPED && playback.currentChunk == part.seq
    GroupRow {
        Text(offset, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary, modifier = Modifier.weight(1f))
        QuietText(LocalContext.current.resources.recordingLength(part.durationMs))
        if (part.playable) {
            IconButton(onClick = { if (current) onPause() else onPlay(part.seq) }) {
                Icon(
                    if (current) Icons.Outlined.PauseCircleOutline else Icons.Outlined.PlayCircleOutline,
                    contentDescription = if (current) {
                        stringResource(R.string.recording_pause)
                    } else {
                        stringResource(R.string.recording_play_from, offset)
                    },
                    tint = c.accent,
                )
            }
        }
    }
}

@Composable
internal fun QuietText(text: String, modifier: Modifier = Modifier, warning: Boolean = false) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = if (warning) OmTheme.colors.warning else OmTheme.colors.textSecondary,
        modifier = modifier,
    )
}

private const val SKIP_MS = 15_000L
