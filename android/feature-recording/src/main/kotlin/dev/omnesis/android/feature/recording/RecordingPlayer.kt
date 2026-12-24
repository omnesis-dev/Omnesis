// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.RecordingChunk
import dev.omnesis.android.transport.dto.RecordingDetail
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The kept audio of a recording laid end to end, so one scrubber covers it. Chunks whose audio is
 * gone take no room. Every length and place is in milliseconds.
 */
data class RecordingTimeline(val segments: List<Segment> = emptyList()) {
    data class Segment(
        val seq: Int,
        /** Where it begins on the scrubber. */
        val start: Long,
        val duration: Long,
        /** Where it begins in the recording itself. */
        val offset: Long,
    )

    val duration: Long get() = segments.lastOrNull()?.let { it.start + it.duration } ?: 0

    /** The segment that holds [position]; the last one at the very end, -1 without audio. */
    fun indexAt(position: Long): Int = segments.indexOfLast { it.start <= position.coerceAtLeast(0) }

    fun startOf(seq: Int): Long? = segments.firstOrNull { it.seq == seq }?.start

    /** Where [position] on the scrubber is in the recording itself. */
    fun recordingOffset(position: Long): Long {
        val segment = segments.getOrNull(indexAt(position)) ?: return 0
        return segment.offset + (position - segment.start).coerceAtMost(segment.duration)
    }

    companion object {
        fun of(detail: RecordingDetail): RecordingTimeline {
            var next = 0L
            return RecordingTimeline(
                detail.chunks.filter { it.playable && it.durationMs > 0 }.sortedBy(RecordingChunk::seq).map { chunk ->
                    val from = detail.recording.startedAt
                    val at = chunk.startedAt
                    val offset = if (from != null && at != null) (at - from).coerceAtLeast(0) else next
                    Segment(chunk.seq, next, chunk.durationMs, offset).also { next += chunk.durationMs }
                },
            )
        }
    }
}

/** One loaded stretch of audio, played from memory. */
interface RecordingAudioOutput {
    /** How far into it playback is, in milliseconds. */
    val currentPosition: Long

    /**
     * Loads [audio] and plays it from [offset]. [onFinish] runs when it played to its end, and
     * [onInterrupted] when the system, not the owner, wants the sound to stop. Throws
     * [IOException] for audio this phone cannot play.
     */
    fun play(audio: ByteArray, offset: Long, onFinish: () -> Unit, onInterrupted: () -> Unit)

    fun stop()
}

data class RecordingPlayback(
    val timeline: RecordingTimeline = RecordingTimeline(),
    val phase: Phase = Phase.STOPPED,
    /** Along the scrubber, in milliseconds. */
    val position: Long = 0,
    val failure: Failure? = null,
) {
    enum class Phase { STOPPED, LOADING, PLAYING }

    /** Why the sound did not start. */
    sealed interface Failure {
        /** The gateway no longer keeps it. */
        data object Gone : Failure
        data object Unplayable : Failure
        data class NotLoaded(val cause: Exception) : Failure
    }

    /** The chunk under the scrubber. */
    val currentChunk: Int? get() = timeline.segments.getOrNull(timeline.indexAt(position))?.seq
}

/**
 * Plays a recording's kept audio, one chunk after the other.
 *
 * The chunk being played is held in memory and nowhere else: nothing private is written to the
 * phone. It stops for a call or another app's sound, when headphones come out and when the app
 * leaves the screen; it goes on only when the owner says so.
 */
class RecordingPlayer(
    private val scope: CoroutineScope,
    private val output: RecordingAudioOutput,
    private val load: suspend (seq: Int) -> ByteArray,
) {
    private class Held(val seq: Int, val audio: ByteArray)

    private val _state = MutableStateFlow(RecordingPlayback())
    val state: StateFlow<RecordingPlayback> = _state.asStateFlow()

    /** The last chunk read, so pausing and seeking inside it reads nothing again. */
    private var held: Held? = null
    private var playing: RecordingTimeline.Segment? = null
    private var work: Job? = null

    /** Takes a re-read recording, keeping the place when its audio did not change. */
    fun update(timeline: RecordingTimeline) {
        val current = _state.value
        if (timeline == current.timeline) return
        pause()
        held = null
        _state.value = RecordingPlayback(timeline, position = current.currentChunk?.let(timeline::startOf) ?: 0)
    }

    fun toggle() {
        if (_state.value.phase == RecordingPlayback.Phase.STOPPED) play() else pause()
    }

    fun play() {
        val current = _state.value
        if (current.timeline.segments.isEmpty()) return
        if (current.position >= current.timeline.duration) _state.update { it.copy(position = 0) }
        start()
    }

    fun playChunk(seq: Int) {
        val start = _state.value.timeline.startOf(seq) ?: return
        pause()
        _state.update { it.copy(position = start) }
        play()
    }

    fun pause() {
        tick()
        work?.cancel()
        work = null
        playing = null
        output.stop()
        _state.update { it.copy(phase = RecordingPlayback.Phase.STOPPED) }
    }

    /** Moves along the scrubber, going on playing from there if it was playing. */
    fun seekTo(position: Long) {
        val wasRunning = _state.value.phase != RecordingPlayback.Phase.STOPPED
        pause()
        _state.update { it.copy(position = position.coerceIn(0, it.timeline.duration)) }
        if (wasRunning) play()
    }

    fun skip(by: Long) {
        tick()
        seekTo(_state.value.position + by)
    }

    /** Reads the output's clock into the position; the page calls it while playing. */
    fun tick() {
        val segment = playing ?: return
        _state.update { it.copy(position = segment.start + output.currentPosition.coerceIn(0, segment.duration)) }
    }

    /** Stops for good and lets go of the audio. */
    fun release() {
        pause()
        held = null
    }

    private fun start() {
        val current = _state.value
        val segment = current.timeline.segments.getOrNull(current.timeline.indexAt(current.position)) ?: return
        _state.update { it.copy(phase = RecordingPlayback.Phase.LOADING, failure = null) }
        held?.takeIf { it.seq == segment.seq }?.let {
            begin(segment, it.audio)
            return
        }
        work = scope.launch {
            val audio = try {
                load(segment.seq)
            } catch (e: CancellationException) {
                throw e
            } catch (_: GatewayException.NotFound) {
                fail(RecordingPlayback.Failure.Gone)
                return@launch
            } catch (e: Exception) {
                fail(RecordingPlayback.Failure.NotLoaded(e))
                return@launch
            }
            held = Held(segment.seq, audio)
            begin(segment, audio)
        }
    }

    private fun begin(segment: RecordingTimeline.Segment, audio: ByteArray) {
        try {
            output.play(
                audio,
                _state.value.position - segment.start,
                onFinish = { if (playing === segment) finished(segment) },
                onInterrupted = { if (playing === segment) pause() },
            )
        } catch (_: IOException) {
            fail(RecordingPlayback.Failure.Unplayable)
            return
        }
        playing = segment
        _state.update { it.copy(phase = RecordingPlayback.Phase.PLAYING) }
    }

    private fun fail(failure: RecordingPlayback.Failure) {
        playing = null
        _state.update { it.copy(phase = RecordingPlayback.Phase.STOPPED, failure = failure) }
    }

    private fun finished(segment: RecordingTimeline.Segment) {
        playing = null
        output.stop()
        val timeline = _state.value.timeline
        val next = timeline.segments.getOrNull(timeline.segments.indexOf(segment) + 1)
        if (next == null) {
            _state.update { it.copy(phase = RecordingPlayback.Phase.STOPPED, position = timeline.duration) }
        } else {
            _state.update { it.copy(position = next.start) }
            start()
        }
    }
}
