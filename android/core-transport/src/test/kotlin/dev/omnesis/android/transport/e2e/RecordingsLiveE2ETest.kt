// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.e2e

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.RecordingsClient
import dev.omnesis.android.transport.client.VoiceClip
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.SpeakerMapping
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** A finished recording and the voices the gateway knows, against a live gateway. */
class RecordingsLiveE2ETest {
    private lateinit var live: LiveGateway
    private lateinit var recordings: RecordingsClient
    private val recordingId get() = live.fixture.recordingId

    @Before
    fun setUp() {
        live = LiveGateway.open()
        recordings = RecordingsClient(live.http)
    }

    @Test
    fun aRecordingIsReadPlayedAndRenamed() = runBlocking<Unit> {
        val detail = recordings.detail(recordingId)
        assertEquals(recordingId, detail.recording.id)
        assertEquals("done", detail.recording.state)
        assertNotNull(detail.recording.startedAt)
        assertEquals(1, detail.recording.chunks.transcribed)
        val chunk = detail.chunks.single()
        assertTrue(chunk.playable)
        assertEquals(60_000L, chunk.durationMs)
        assertTrue(recordings.chunkAudio(recordingId, chunk.seq).decodeToString().contains("mockups"))

        val title = detail.recording.title
        assertEquals("Workshop sync", recordings.setTitle(recordingId, "Workshop sync").title)
        assertTrue(recordings.list(20).any { it.id == recordingId && it.title == "Workshop sync" })
        recordings.setTitle(recordingId, title)
        val conversation = detail.recording.conversations.first().number
        recordings.setTitle(recordingId, "The mockups", conversation)
        assertEquals(
            "The mockups",
            recordings.detail(recordingId).recording.conversations.first { it.number == conversation }.title,
        )
    }

    @Test
    fun whoSpokeAndWhoWasThereAreNamed() = runBlocking<Unit> {
        val speakers = recordings.speakers(recordingId).speakers
        assertEquals(2, speakers.size)
        assertTrue(speakers.all { it.talkMs > 0 && it.samples.isNotEmpty() })
        val guest = speakers.first().speaker
        val named = recordings.setSpeaker(recordingId, guest, SpeakerMapping.Name("Jamie Lopez"))
        assertEquals("Jamie Lopez", named.single { it.speaker == guest }.name)
        assertFalse(recordings.setSpeaker(recordingId, guest, SpeakerMapping.Clear).single { it.speaker == guest }.mapped)

        val participant = NewParticipant.Name("David Lin")
        val present = recordings.addParticipant(recordingId, participant)
        assertEquals("David Lin", present.single { it.key == participant.key }.name)
        val suggestions = recordings.suggestions(recordingId)
        assertTrue(suggestions.all { it.key.isNotBlank() && it.kind.isNotBlank() })
        recordings.dismissSuggestion(recordingId, "name:nobody")
        assertFalse(recordings.removeParticipant(recordingId, participant.key).any { it.key == participant.key })
    }

    @Test
    fun voicesAreEnrolledAndForgotten() = runBlocking<Unit> {
        val spoken = """{"segments":[{"startMs":0,"endMs":30000,"voice":"owner","text":"A fictional reading."}]}"""
        val clip = VoiceClip(spoken.toByteArray(), "voice.aac", "audio/aac")
        val empty = recordings.selfVoice()
        assertEquals("match", empty.setting)
        assertTrue(empty.ready)
        assertTrue(empty.minSpeechMs > 0)
        val enrolled = recordings.enrolSelfVoice(clip)
        assertEquals(live.deviceId, enrolled.profiles.single().deviceId)
        assertTrue(enrolled.profiles.single().speechMs > 0)
        assertNotNull(enrolled.profiles.single().enrolledAt)
        recordings.deleteSelfVoice()
        assertTrue(recordings.selfVoice().profiles.isEmpty())

        val voice = recordings.enrolKnownVoice(clip, NewParticipant.Name("Sarah Mendez"))
        assertEquals("Sarah Mendez", recordings.knownVoices().voices.single { it.id == voice.id }.name)
        recordings.deleteKnownVoice(voice.id)
        assertTrue(recordings.knownVoices().voices.none { it.id == voice.id })
    }

    @Test
    fun restoredAudioAsksForNothingHere() = runBlocking<Unit> {
        val review = recordings.restoreReview()
        assertFalse(review.reviewRequired)
        assertEquals(1, review.keepAudioDays)
        assertEquals("replay", review.transcriberAssignment)
        assertTrue(review.version.isNotBlank())
        assertEquals(409, failure<GatewayException.ServerError> { recordings.resumeRestored("stale", noPasskey) }.status)
    }

    @Test
    fun aRecordingIsDeleted() = runBlocking<Unit> {
        val spare = live.fixture.spareRecordingId
        recordings.delete(spare)
        failure<GatewayException.NotFound> { recordings.detail(spare) }
        assertTrue(recordings.list(20).none { it.id == spare })
    }
}
