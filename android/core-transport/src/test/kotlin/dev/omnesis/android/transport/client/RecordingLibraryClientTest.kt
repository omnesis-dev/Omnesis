// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.GatewayStepUp
import java.time.Instant
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/** Listening to, titling and deleting recordings, voices, and the restore review. All data is invented. */
class RecordingLibraryClientTest {
    private lateinit var server: MockWebServer
    private lateinit var library: RecordingLibrary

    @Before fun setUp() {
        server = MockWebServer()
        server.start()
        library = RecordingsClient(GatewayHttp(OkHttpClient(), server.url("/"), "fictional-token"))
    }

    @After fun tearDown() = server.shutdown()

    private fun answer(body: String, status: Int = 200) = server.enqueue(MockResponse().setResponseCode(status).setBody(body))

    private fun sent(): String = server.takeRequest().let { "${it.method} ${it.path}" }

    @Test fun `a recording is read with its chunks and conversations`() = runTest {
        answer(
            """{"recording":{"id":"r1","title":"Kitchen plans","startedAt":"2030-01-02T10:00:00.000Z","durationMs":1200000,
            |"state":"done","chunkCount":3,"chunks":{"received":3,"failed":1},"reviewRequired":true,"future":{"a":1},
            |"conversations":[{"n":1,"title":"Breakfast","titled":true,"documentId":"d1"},{"title":"no number"}]},
            |"chunks":[{"seq":0,"startedAt":"2030-01-02T10:00:00.000Z","durationMs":600000,"status":"transcribed","audio":true},
            |{"seq":1,"durationMs":600000,"status":"pending","audio":true},{"status":"silent"},7]}""".trimMargin(),
        )
        val detail = library.detail("r1")
        assertEquals("GET /recordings/r1/chunks", sent())
        assertEquals("Kitchen plans", detail.recording.title)
        assertEquals(Instant.parse("2030-01-02T10:00:00Z").toEpochMilli(), detail.recording.startedAt)
        assertEquals(1, detail.recording.chunks.failed)
        assertTrue(detail.recording.reviewRequired)
        assertEquals(listOf(1), detail.recording.conversations.map { it.number })
        assertEquals(listOf(0, 1), detail.chunks.map { it.seq })
        assertTrue(detail.chunks[0].playable)
        assertFalse("still waiting to be transcribed", detail.chunks[1].playable)
    }

    @Test fun `audio is fetched with the pairing's token and kept out of caches`() = runTest {
        server.enqueue(MockResponse().setBody(Buffer().write(byteArrayOf(1, 2, 3))))
        assertArrayEquals(byteArrayOf(1, 2, 3), library.chunkAudio("r1", 4))
        val request = server.takeRequest()
        assertEquals("/recordings/r1/chunks/4/audio", request.path)
        assertEquals("Bearer fictional-token", request.getHeader("Authorization"))
        assertEquals("no-store", request.getHeader("Cache-Control"))
    }

    @Test fun `titles go to the recording or to one conversation`() = runTest {
        val renamed = """{"id":"r1","title":"Kitchen planning","state":"done"}"""
        answer(renamed)
        answer(renamed)
        assertEquals("Kitchen planning", library.setTitle("r1", "Kitchen planning").title)
        library.setTitle("r1", "Kitchen planning", conversation = 2)
        val whole = server.takeRequest()
        assertEquals("PUT", whole.method)
        assertEquals("/recordings/r1/title", whole.path)
        assertEquals("""{"title":"Kitchen planning"}""", whole.body.readUtf8())
        assertEquals("PUT /recordings/r1/conversations/2/title", sent())
    }

    @Test fun `suggestions are asked for by conversation and dismissed by key`() = runTest {
        answer(
            """{"suggestions":[{"key":"person:p1","kind":"person","personId":"p1","name":"Sarah Mendez","evidence":"Planning"},
            |{"key":"title:x","kind":"title","title":"Planning"},{"kind":"title"}]}""".trimMargin(),
        )
        answer("{}")
        val found = library.suggestions("r1", conversation = 2)
        assertEquals("GET /recordings/r1/suggestions?conversation=2", sent())
        assertEquals(listOf("person:p1", "title:x"), found.map { it.key })
        library.dismissSuggestion("r1", "person:p1")
        val dismissed = server.takeRequest()
        assertEquals("/recordings/r1/suggestions/dismiss", dismissed.path)
        assertEquals("""{"key":"person:p1"}""", dismissed.body.readUtf8())
    }

    @Test fun `enrolling sends the clip and who it is`() = runTest {
        answer("""{"id":"v1","personId":null,"name":"Maya","current":true}""", status = 201)
        val clip = VoiceClip(byteArrayOf(9, 9), "voice.m4a", "audio/mp4")
        assertEquals("Maya", library.enrolKnownVoice(clip, NewParticipant.Name("Maya"), voiceId = "v1").name)
        val request = server.takeRequest()
        assertEquals("/recordings/voices", request.path)
        val body = request.body.readUtf8()
        assertTrue(body.contains("name=\"name\""))
        assertTrue(body.contains("name=\"voiceId\""))
        assertFalse(body.contains("name=\"personId\""))
        assertTrue(body.contains("name=\"audio\"; filename=\"voice.m4a\""))
    }

    @Test fun `my voice is read, and deleted here or for another device`() = runTest {
        answer(
            """{"setting":"match","ready":false,"minSpeechMs":15000,"profile":null,
            |"profiles":[{"deviceId":null,"enrolledAt":"2030-01-02T10:00:00Z","current":false}]}""".trimMargin(),
        )
        answer("{}")
        answer("{}")
        val status = library.selfVoice()
        assertFalse(status.ready)
        assertNull(status.profile)
        assertFalse(status.profiles.single().current)
        assertEquals("GET /recordings/self-voice", sent())
        library.deleteSelfVoice()
        assertEquals("DELETE /recordings/self-voice", sent())
        library.deleteSelfVoice("none")
        assertEquals("DELETE /recordings/self-voice?device=none", sent())
    }

    @Test fun `resuming names the choices read and says this app confirms`() = runTest {
        answer("{}")
        library.resumeRestored("version-a") { _, _ -> error("no confirmation was asked for") }
        val request = server.takeRequest()
        assertEquals("POST /admin/recordings/restore-review/resume", "${request.method} ${request.path}")
        assertEquals("""{"version":"version-a"}""", request.body.readUtf8())
        GatewayStepUp.APP_HEADERS.forEach { (name, value) -> assertEquals(value, request.getHeader(name)) }
    }

    @Test fun `the review is read strictly`() = runTest {
        answer(
            """{"reviewRequired":true,"hasPendingChunks":true,"keepAudioDays":7,"transcriberAssignment":null,
            |"speakers":"local","version":"a","later":1}""".trimMargin(),
        )
        assertTrue(library.restoreReview().needsModel)
        answer("""{"reviewRequired":true}""")
        try {
            library.restoreReview()
            fail("choices nobody can read are not something to agree to")
        } catch (_: GatewayException) {
        }
    }
}
