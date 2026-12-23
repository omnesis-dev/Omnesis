// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.RecordingChunk
import dev.omnesis.android.transport.dto.RecordingConversation
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.http.GatewayStepUpException
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

// The words recordings are shown in, the same ones the web portal and the iPhone app use.

/** A line a view model asks for, resolved in the phone's language where it is shown. */
sealed interface RecordingText {
    data class Words(@StringRes val id: Int, val args: List<Any> = emptyList()) : RecordingText

    /** The gateway's own sentence. */
    data class Said(val text: String) : RecordingText
}

fun RecordingText.resolve(resources: Resources): String = when (this) {
    is RecordingText.Words -> resources.getString(id, *args.toTypedArray())
    is RecordingText.Said -> text
}

@Composable
fun RecordingText.resolved(): String = resolve(LocalContext.current.resources)

/**
 * What an action that did not go through says, or null when the owner left the passkey page.
 * The gateway's own sentence wins over [fallback].
 */
internal fun recordingFailure(error: Exception, @StringRes fallback: Int): RecordingText? = when (error) {
    is GatewayStepUpException -> when (error.reason) {
        GatewayStepUpException.Reason.CANCELLED -> null
        GatewayStepUpException.Reason.NOT_CONFIRMED -> RecordingText.Words(R.string.recording_step_up_not_confirmed)
        GatewayStepUpException.Reason.UNAVAILABLE -> RecordingText.Words(R.string.recording_step_up_unavailable)
        GatewayStepUpException.Reason.UNEXPECTED -> RecordingText.Words(R.string.recording_step_up_unexpected)
    }
    is GatewayException.Forbidden ->
        RecordingText.Words(if (error.code == "STEP_UP_UNAVAILABLE") R.string.recording_step_up_unavailable else fallback)
    // Without a code the body is not the gateway's own sentence: a proxy's page, or nothing.
    is GatewayException.ServerError -> error.body?.takeIf { it.isNotBlank() && error.code != null }?.let { said ->
        if (error.code in TOO_SHORT) RecordingText.Words(R.string.recording_voice_too_short, listOf(said)) else RecordingText.Said(said)
    } ?: RecordingText.Words(fallback)
    else -> RecordingText.Words(fallback)
}

private val TOO_SHORT = setOf("SELF_VOICE_TOO_SHORT", "VOICE_TOO_SHORT")

/** "45 s", "12 min" or "1 h 05 min". */
internal fun Resources.recordingLength(ms: Long): String {
    val seconds = ((ms + 500) / 1000).coerceAtLeast(0)
    if (seconds < 60) return getString(R.string.recording_seconds, seconds.toInt())
    val minutes = ((seconds + 30) / 60).toInt()
    if (minutes < 60) return getString(R.string.recording_minutes, minutes)
    return getString(R.string.recording_hours, minutes / 60, (minutes % 60).toString().padStart(2, '0'))
}

/** A place in a recording: "04:05", or "1:04:05" past the first hour. */
internal fun recordingClock(ms: Long): String {
    val total = (ms / 1000).coerceAtLeast(0)
    val clock = "%02d:%02d".format((total / 60) % 60, total % 60)
    return if (total >= 3600) "${total / 3600}:$clock" else clock
}

internal fun recordingMoment(at: Long): String =
    DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).format(at.local())

internal fun recordingDay(at: Long?): String =
    at?.let { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(it.local()) } ?: "–"

private fun Long.local() = Instant.ofEpochMilli(this).atZone(ZoneId.systemDefault())

internal fun Resources.recordingStateLabel(state: String): String = getString(
    when (state) {
        "recording" -> R.string.recording_state_recording
        "transcribing" -> R.string.recording_state_transcribing
        "done" -> R.string.recording_state_done
        else -> R.string.recording_state_unknown
    },
)

internal fun Resources.recordingChunkStatus(chunk: RecordingChunk): String {
    val status = getString(
        when (chunk.status) {
            "pending" -> R.string.recording_chunk_pending
            "transcribed" -> R.string.recording_chunk_transcribed
            "failed" -> R.string.recording_chunk_failed
            "silent" -> R.string.recording_chunk_silent
            else -> R.string.recording_state_unknown
        },
    )
    return if (chunk.interrupted) getString(R.string.recording_chunk_interrupted, status) else status
}

/** "3 of 5 chunks · 1 waiting · 1 not transcribed". */
internal fun Resources.recordingChunkSummary(recording: RecordingOverview): String {
    val received = recording.chunks.received
    val total = maxOf(recording.chunkCount ?: received, received)
    val all = if (total == 1) getString(R.string.recording_one_chunk) else getString(R.string.recording_chunks, total)
    return listOfNotNull(
        if (total > received) getString(R.string.recording_chunks_of, received, all) else all,
        recording.chunks.pending.takeIf { it > 0 }?.let { getString(R.string.recording_chunks_waiting, it) },
        recording.chunks.failed.takeIf { it > 0 }?.let { getString(R.string.recording_chunks_failed, it) },
    ).joinToString(" · ")
}

/** "10:00 · 12 min": when a conversation started, and how long it went on. */
internal fun Resources.recordingConversationSpan(conversation: RecordingConversation): String? {
    val start = conversation.startedAt ?: return null
    val clock = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).format(start.local())
    val end = conversation.endedAt ?: return clock
    return "$clock · ${recordingLength(end - start)}"
}

internal fun Resources.knownVoiceName(voice: KnownVoice): String {
    val name = voice.name ?: return getString(R.string.recording_voice_nobody)
    return if (voice.personId == null) name else getString(R.string.recording_from_people, name)
}

/** What resuming does with audio that is still saved. */
internal fun Resources.recordingRestoreDeletion(days: Int): String =
    if (days == 0) getString(R.string.recording_restore_audio_now) else getString(R.string.recording_restore_audio_days, days)

internal fun Resources.recordingRestoreSpeakers(speakers: String): String = when (speakers) {
    "local" -> getString(R.string.recording_restore_speakers_local)
    "off" -> getString(R.string.recording_restore_speakers_off)
    "replay" -> getString(R.string.recording_restore_speakers_replay)
    else -> speakers
}
