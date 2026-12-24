// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording

import dev.omnesis.android.feature.recording.RecordingPlayback.Phase
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.RecordingChunk
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RecordingPlayerTest {
    private class Output : RecordingAudioOutput {
        override var currentPosition = 0L
        val played = mutableListOf<Pair<Int, Long>>()
        var finish: () -> Unit = {}
        var interrupt: () -> Unit = {}
        var broken = false

        override fun play(audio: ByteArray, offset: Long, onFinish: () -> Unit, onInterrupted: () -> Unit) {
            if (broken) throw IOException("not audio")
            played += audio.single().toInt() to offset
            currentPosition = offset
            finish = onFinish
            interrupt = onInterrupted
        }

        override fun stop() = Unit
    }

    private val output = Output()
    private val reads = mutableListOf<Int>()

    /** Two kept chunks of 60 s and 20 s, with a deleted, a waiting and a silent one between them. */
    private val timeline = RecordingTimeline.of(
        RecordingDetail(
            RecordingOverview("r", "Plans", startedAt = 1_000_000),
            listOf(
                RecordingChunk(4, startedAt = 1_240_000, durationMs = 20_000, audio = true),
                RecordingChunk(0, startedAt = 1_000_000, durationMs = 60_000, audio = true),
                RecordingChunk(1, startedAt = 1_060_000, durationMs = 60_000),
                RecordingChunk(2, startedAt = 1_120_000, durationMs = 60_000, status = "pending", audio = true),
                RecordingChunk(3, startedAt = 1_180_000, durationMs = 0, status = "silent", audio = true),
            ),
        ),
    )

    private fun TestScope.player(load: suspend (Int) -> ByteArray = { seq -> reads += seq; byteArrayOf(seq.toByte()) }) =
        RecordingPlayer(this, output, load).also { it.update(timeline) }

    @Test fun theTimelineHoldsOnlyKeptAudio() {
        assertEquals(listOf(0, 4), timeline.segments.map { it.seq })
        assertEquals(80_000, timeline.duration)
        assertEquals(1, timeline.indexAt(60_000))
        // Ten seconds into the second kept chunk is four minutes ten into the recording.
        assertEquals(250_000, timeline.recordingOffset(70_000))
        assertEquals(0, RecordingTimeline().recordingOffset(5))
    }

    @Test fun itSeeksReadsAChunkOnceAndGoesOnToTheNext() = runTest {
        val player = player()
        player.play()
        assertEquals(Phase.LOADING, player.state.value.phase)
        runCurrent()
        player.seekTo(30_000)
        assertEquals(listOf(0 to 0L, 0 to 30_000L), output.played)
        assertEquals(listOf(0), reads)
        output.finish()
        runCurrent()
        assertEquals(4 to 0L, output.played.last())
        assertEquals(4, player.state.value.currentChunk)
        output.finish()
        assertEquals(Phase.STOPPED, player.state.value.phase)
        assertEquals(80_000, player.state.value.position)
        // From the end it starts over.
        player.toggle()
        runCurrent()
        assertEquals(0 to 0L, output.played.last())
    }

    @Test fun anInterruptionStopsItWhereItWas() = runTest {
        val player = player()
        player.playChunk(4)
        runCurrent()
        output.currentPosition = 5_000
        output.interrupt()
        assertEquals(Phase.STOPPED, player.state.value.phase)
        assertEquals(65_000, player.state.value.position)
        player.skip(-15_000)
        assertEquals(50_000, player.state.value.position)
        assertEquals("a stopped player stays stopped", 1, output.played.size)
    }

    @Test fun aPausedLoadNeverStartsPlaying() = runTest {
        val arriving = CompletableDeferred<ByteArray>()
        val player = player { arriving.await() }
        player.play()
        runCurrent()
        player.pause()
        arriving.complete(byteArrayOf(0))
        runCurrent()
        assertEquals(emptyList<Any>(), output.played)
        assertEquals(Phase.STOPPED, player.state.value.phase)
    }

    @Test fun itSaysWhyThereIsNoSound() = runTest {
        val gone = player { throw GatewayException.NotFound() }
        gone.play()
        runCurrent()
        assertEquals(RecordingPlayback.Failure.Gone, gone.state.value.failure)
        assertEquals(Phase.STOPPED, gone.state.value.phase)

        output.broken = true
        val broken = player()
        broken.play()
        runCurrent()
        assertEquals(RecordingPlayback.Failure.Unplayable, broken.state.value.failure)
        output.broken = false
        broken.play()
        runCurrent()
        assertNull(broken.state.value.failure)
    }

    @Test fun aReReadRecordingKeepsItsPlaceUnlessItsAudioChanged() = runTest {
        val player = player()
        player.playChunk(4)
        runCurrent()
        player.update(timeline.copy())
        assertEquals(Phase.PLAYING, player.state.value.phase)
        player.update(RecordingTimeline(listOf(RecordingTimeline.Segment(4, 0, 20_000, 240_000))))
        assertEquals(Phase.STOPPED, player.state.value.phase)
        assertEquals(0, player.state.value.position)
    }
}
