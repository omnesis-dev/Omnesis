// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Event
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.components.OmnesisPill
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
    /** Say the speaker (0: someone present without a turn) is the suggested person. */
    val onAcceptPerson: (speaker: Int, RecordingSuggestion) -> Unit = { _, _ -> },
    val onTogglePlay: () -> Unit = {},
    val onPlayChunk: (Int) -> Unit = {},
    val onSeek: (Long) -> Unit = {},
    val onSkip: (Long) -> Unit = {},
)

/** The words of a recording's page around who spoke: what it is and how far the gateway has got. */
@Composable
internal fun RecordingHeaderCard(recording: RecordingOverview, page: RecordingPageUiState, actions: RecordingPageActions) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Text(
                recording.title,
                style = MaterialTheme.typography.titleMedium,
                color = c.textPrimary,
                modifier = Modifier.weight(1f),
            )
            RecordingStatePill(recording.state)
        }
        recording.startedAt?.let { QuietText(stringResource(R.string.recording_started, recordingMoment(it))) }
        QuietText("${resources.recordingLength(recording.durationMs)} · ${resources.recordingChunkSummary(recording)}")
        if (recording.reviewRequired) QuietText(stringResource(R.string.recording_paused_after_restore), warning = true)
        if (recording.conversations.isEmpty()) {
            TitleSuggestion(null, page, actions)
            TranscriptButton(recording.documentId, actions)
        }
        page.failure?.let {
            Text(it.resolved(), style = MaterialTheme.typography.bodySmall, color = c.danger, modifier = Modifier.padding(top = OmSpacing.sm))
        }
    }
}

/** One conversation of a split all-day recording, above its speakers. */
@Composable
internal fun RecordingConversationCard(conversation: RecordingConversation, page: RecordingPageUiState, actions: RecordingPageActions) {
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Text(conversation.title, style = MaterialTheme.typography.titleMedium, color = OmTheme.colors.textPrimary)
        LocalContext.current.resources.recordingConversationSpan(conversation)?.let { QuietText(it) }
        TitleSuggestion(conversation, page, actions)
        TranscriptButton(conversation.documentId, actions)
    }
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
private fun TitleSuggestion(conversation: RecordingConversation?, page: RecordingPageUiState, actions: RecordingPageActions) {
    val suggestion = page.title(conversation) ?: return
    Text(
        stringResource(R.string.recording_calendar_title, suggestion.title.orEmpty()),
        style = MaterialTheme.typography.bodyMedium,
        color = OmTheme.colors.textPrimary,
        modifier = Modifier.padding(top = OmSpacing.sm),
    )
    Row(Modifier.offset(x = -OmSpacing.md)) {
        TextButton(onClick = { actions.onUseTitle(suggestion, conversation?.number) }, enabled = !page.busy) {
            Text(stringResource(R.string.recording_use_title))
        }
        TextButton(onClick = { actions.onDismissSuggestion(suggestion) }, enabled = !page.busy) {
            Text(stringResource(R.string.recording_dismiss), color = OmTheme.colors.textSecondary)
        }
    }
}

@Composable
private fun TranscriptButton(documentId: String?, actions: RecordingPageActions) {
    if (documentId == null) return
    TextButton(
        onClick = { actions.onOpenTranscript(documentId) },
        modifier = Modifier.offset(x = -OmSpacing.md).testTag("recording-open-transcript"),
    ) {
        Icon(Icons.AutoMirrored.Outlined.Notes, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(OmSpacing.sm))
        Text(stringResource(R.string.recording_open_transcript))
    }
}

/** Someone on the owner's calendar at the time, to take or to put away. */
@Composable
internal fun RecordingPersonSuggestion(
    suggestion: RecordingSuggestion,
    enabled: Boolean,
    onAccept: () -> Unit,
    onDismiss: () -> Unit,
) {
    val c = OmTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier
                .weight(1f)
                .heightIn(min = 48.dp)
                .clickable(enabled = enabled, onClickLabel = stringResource(R.string.recording_names_them), onClick = onAccept),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            Icon(Icons.Outlined.Event, contentDescription = null, tint = c.accent, modifier = Modifier.size(20.dp))
            Column {
                Text(suggestion.name.orEmpty(), style = MaterialTheme.typography.bodyMedium, color = c.accent)
                suggestion.evidence?.let { QuietText(stringResource(R.string.recording_on_calendar, it)) }
            }
        }
        IconButton(onClick = onDismiss, enabled = enabled) {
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
internal fun RecordingPlayerCard(playback: RecordingPlayback, actions: RecordingPageActions) {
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

/** Every stretch the phone sent, and playing from it while its audio is kept. */
@Composable
internal fun RecordingChunksCard(detail: RecordingDetail, playback: RecordingPlayback, onPlay: (Int) -> Unit, onPause: () -> Unit) {
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Text(stringResource(R.string.recording_chunks_title), style = MaterialTheme.typography.titleSmall, color = OmTheme.colors.textPrimary)
        if (detail.chunks.isEmpty()) QuietText(stringResource(R.string.recording_no_chunks))
        detail.chunks.forEach { chunk -> ChunkRow(chunk, detail.recording.startedAt, playback, onPlay, onPause) }
    }
}

@Composable
private fun ChunkRow(
    chunk: RecordingChunk,
    startedAt: Long?,
    playback: RecordingPlayback,
    onPlay: (Int) -> Unit,
    onPause: () -> Unit,
) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    val at = chunk.startedAt
    val offset = if (startedAt != null && at != null) recordingClock(at - startedAt) else "–"
    val current = playback.phase != RecordingPlayback.Phase.STOPPED && playback.currentChunk == chunk.seq
    Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        QuietText(offset, Modifier.widthIn(min = 56.dp))
        Column(Modifier.weight(1f)) {
            Text(
                listOf(resources.recordingLength(chunk.durationMs), resources.recordingChunkStatus(chunk)).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium,
                color = if (chunk.status == "failed") c.danger else c.textPrimary,
            )
            val until = chunk.audioDeletedAt
            if (chunk.playable && until != null) QuietText(stringResource(R.string.recording_audio_until, recordingMoment(until)))
        }
        if (chunk.playable) {
            IconButton(onClick = { if (current) onPause() else onPlay(chunk.seq) }) {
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
        } else {
            Box(Modifier.size(48.dp))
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
