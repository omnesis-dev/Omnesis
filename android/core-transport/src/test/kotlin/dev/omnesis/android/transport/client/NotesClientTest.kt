// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.CreateNoteBody
import dev.omnesis.android.transport.dto.NoteEntryDto
import dev.omnesis.android.transport.dto.NoteLoopDto
import dev.omnesis.android.transport.dto.NoteMomentDto
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.VoiceNoteBody
import java.nio.file.Files
import dev.omnesis.android.transport.http.GatewayHttp
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * Wire contract for the quick-capture `/notes` surface (OkHttp MockWebServer).
 * Fixture JSON mirrors the gateway's captured response shape; all sample data
 * is invented (privacy rule), never sourced from the corpus.
 */
class NotesClientTest {

    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun client() = NotesClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))

    private val entryJson = """
        {"id":"n1","day":"2026-07-13","capturedAt":"2026-07-13T09:15:00.000Z",
         "updatedAt":"2026-07-13T09:15:00.000Z","text":"Ask Maya Reeves about the demo",
         "surface":"android-tile","deviceId":"dev-42"}
    """.trimIndent()

    @Test
    fun handoff_receipt_decodes_as_an_ordinary_done_note() {
        val note = OmnesisJson.decodeFromString<NoteEntryDto>(
            """{"id":"note_example","day":"2026-11-01","capturedAt":"2026-11-01T10:00:00Z",
                "updatedAt":"2026-11-01T10:00:00Z","text":"Repair the telescope","taskId":"task_example",
                "agent":{"state":"done","receipt":{"text":"Which part needs replacing?","changes":[],
                "conversationId":"conversation_example"}}}""",
        )
        assertEquals("task_example", note.taskId)
        assertEquals("done", note.agent?.state)
        assertEquals("conversation_example", note.agent?.receipt?.conversationId)
    }

    @Test
    fun provenance_names_the_combined_note_of_a_day_or_nothing() = runTest {
        server.enqueue(MockResponse().setBody("""{"documentId":"doc-1","tasks":[]}"""))
        assertEquals("doc-1", client().provenance("2026-07-13", "Europe/London").documentId)
        val url = server.takeRequest().requestUrl!!
        assertEquals("/notes/provenance", url.encodedPath)
        assertEquals("2026-07-13", url.queryParameter("day"))
        assertEquals("Europe/London", url.queryParameter("timeZone"))

        server.enqueue(MockResponse().setBody("""{"documentId":null}"""))
        assertNull(client().provenance("2026-07-14", "UTC").documentId)
    }

    @Test
    fun provenance_keeps_every_reference_it_can_read() = runTest {
        server.enqueue(MockResponse().setBody("""{"documentId":"doc-1",
            "mentions":[{"id":"m1","kind":"deadline","label":"Entry form due","start":"2026-07-20T00:00:00.000Z"},{"id":"m2"}],
            "annotations":"later","loops":[{"id":"l1","title":"Reserve a room","status":"open"}]}"""))
        val found = client().provenance("2026-07-13", "UTC")
        assertEquals("doc-1", found.documentId)
        assertEquals(listOf(NoteMomentDto("m1", "Entry form due", "deadline", "2026-07-20T00:00:00.000Z")), found.mentions)
        assertEquals(emptyList<NoteMomentDto>(), found.annotations)
        assertEquals(listOf(NoteLoopDto("l1", "Reserve a room", "open")), found.loops)
    }

    @Test
    fun routeCapturePostsOnlyTextAndDecodesRoute() = runTest {
        server.enqueue(MockResponse().setBody("""{"route":"ask"}"""))
        assertEquals("ask", client().routeCapture("Where is the example document?").route)
        val request = server.takeRequest()
        assertEquals("/watch/capture/route", request.path)
        assertEquals("Bearer tok", request.getHeader("Authorization"))
        assertEquals("""{"text":"Where is the example document?"}""", request.body.readUtf8())
    }

    @Test
    fun unavailableWatchRoutingDoesNotTryASeparatePhoneClassifier() = runTest {
        server.enqueue(MockResponse().setResponseCode(404).setBody("Not found"))
        try {
            client().routeCapture("Where is the example document?")
            fail("Expected missing Watch routing to remain unavailable")
        } catch (_: GatewayException.NotFound) {
            assertEquals(1, server.requestCount)
            assertEquals("/watch/capture/route", server.takeRequest().path)
        }
    }

    @Test
    fun transcribeCaptureSendsRawAudioWithoutCreatingNote() = runTest {
        val audio = Files.createTempFile("capture", ".wav").toFile()
        try {
            audio.writeBytes(byteArrayOf(1, 2, 3))
            server.enqueue(MockResponse().setBody("""{"available":true,"text":"Example question"}"""))
            assertEquals("Example question", client().transcribeCapture(audio, "audio/wav"))
            val request = server.takeRequest()
            assertEquals("/watch/capture/transcribe", request.path)
            assertEquals("audio/wav", request.getHeader("Content-Type"))
            assertTrue(byteArrayOf(1, 2, 3).contentEquals(request.body.readByteArray()))
        } finally { audio.delete() }
    }

    @Test
    fun olderGatewayUsesTheLegacyTranscriberOnlyAfterMissingCaptureRoute() = runTest {
        val audio = Files.createTempFile("capture-legacy", ".wav").toFile()
        try {
            audio.writeBytes(byteArrayOf(1, 2, 3))
            server.enqueue(MockResponse().setResponseCode(404).setBody("Not found"))
            server.enqueue(MockResponse().setBody("""{"available":true,"text":"Example question"}"""))
            assertEquals("Example question", client().transcribeCapture(audio, "audio/wav"))
            assertEquals("/watch/capture/transcribe", server.takeRequest().path)
            val legacy = server.takeRequest()
            assertEquals("/inference/transcribe", legacy.path)
            assertEquals("Bearer tok", legacy.getHeader("Authorization"))
            assertTrue(byteArrayOf(1, 2, 3).contentEquals(legacy.body.readByteArray()))
        } finally { audio.delete() }
    }

    @Test
    fun disabledTranscriptionNeverRetriesTheLegacyEndpoint() = runTest {
        val audio = Files.createTempFile("capture-disabled", ".wav").toFile()
        try {
            audio.writeBytes(byteArrayOf(1, 2, 3))
            server.enqueue(MockResponse().setResponseCode(409).setBody("""{"error":"Dictation disabled"}"""))
            try {
                client().transcribeCapture(audio, "audio/wav")
                fail("Expected disabled transcription refusal")
            } catch (_: GatewayException) {
                assertEquals(1, server.requestCount)
            }
        } finally { audio.delete() }
    }

    @Test
    fun create_posts_full_body_and_decodes_created_entry() = runTest {
        server.enqueue(MockResponse().setResponseCode(201).setBody(entryJson))
        val entry = client().create(
            CreateNoteBody(
                text = "Ask Maya Reeves about the demo",
                id = "3f1a2b64-8c05-4e7d-9a11-5b0c2d6e7f80",
                capturedAt = "2026-07-13T09:15:00.000Z",
                surface = "android-tile",
                deviceId = "dev-42",
                capturedTimeZoneId = "Europe/Lisbon",
                capturedUtcOffsetSeconds = 3600,
            ),
        )
        assertEquals("n1", entry.id)
        assertEquals("2026-07-13", entry.day)
        assertEquals("android-tile", entry.surface)
        assertEquals("dev-42", entry.deviceId)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/notes", req.path)
        val sent = OmnesisJson.parseToJsonElement(req.body.readUtf8()).jsonObject
        assertEquals("Ask Maya Reeves about the demo", sent["text"]?.jsonPrimitive?.content)
        // The client idempotency key is serialized when present (and, per the
        // omits-null test below, absent when not).
        assertEquals("3f1a2b64-8c05-4e7d-9a11-5b0c2d6e7f80", sent["id"]?.jsonPrimitive?.content)
        assertEquals("2026-07-13T09:15:00.000Z", sent["capturedAt"]?.jsonPrimitive?.content)
        assertEquals("android-tile", sent["surface"]?.jsonPrimitive?.content)
        assertEquals("Europe/Lisbon", sent["capturedTimeZoneId"]?.jsonPrimitive?.content)
        assertEquals("3600", sent["capturedUtcOffsetSeconds"]?.jsonPrimitive?.content)
    }

    @Test
    fun create_omits_null_optionals_from_the_body() = runTest {
        server.enqueue(MockResponse().setResponseCode(201).setBody(entryJson))
        client().create(CreateNoteBody(text = "Buy espresso beans"))
        val sent = OmnesisJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(setOf("text"), sent.keys)
    }

    @Test
    fun non_experimental_gateway_404_maps_to_not_found() = runTest {
        // Older gateways may not expose the /notes surface.
        server.enqueue(MockResponse().setResponseCode(404).setBody("Not found"))
        try {
            client().create(CreateNoteBody(text = "hello"))
            fail("expected GatewayException.NotFound")
        } catch (e: GatewayException.NotFound) {
            // expected
        }
    }

    @Test
    fun entry_decode_tolerates_omitted_optionals() {
        val entry = OmnesisJson.decodeFromString(
            NoteEntryDto.serializer(),
            """{"id":"n9","day":"2026-07-13","capturedAt":"2026-07-13T07:00:00.000Z",
                "updatedAt":"2026-07-13T07:00:00.000Z","text":"water the plants"}""",
        )
        assertNull(entry.surface)
        assertNull(entry.deviceId)
    }

    @Test
    fun create_voice_uploads_the_note_json_and_the_audio_as_multipart() = runTest {
        val audio = Files.createTempFile("voice", ".wav").toFile().apply { writeText("RIFF-invented") }
        try {
            server.enqueue(MockResponse().setResponseCode(202).setBody("""{"id":"n7","transcription":"pending"}"""))
            val accepted = client().createVoice(
                VoiceNoteBody(
                    id = "3f1a2b64-8c05-4e7d-9a11-5b0c2d6e7f80",
                    text = "Order more filament",
                    capturedAt = "2026-07-13T09:15:00.000Z",
                    surface = "android-tile",
                    deviceId = "dev-42",
                    language = "en-GB",
                    capturedTimeZoneId = "America/Halifax",
                    capturedUtcOffsetSeconds = -10800,
                ),
                audio,
                "audio/wav",
            )
            assertEquals("n7", accepted.id)
            assertEquals("pending", accepted.transcription)

            val req = server.takeRequest()
            assertEquals("POST", req.method)
            assertEquals("/notes/voice", req.path)
            assertEquals("Bearer tok", req.getHeader("Authorization"))
            assertTrue(req.getHeader("Content-Type")!!.startsWith("multipart/form-data; boundary="))
            val body = req.body.readUtf8()
            assertTrue(body.contains("Content-Disposition: form-data; name=\"note\""))
            assertTrue(body.contains("\"id\":\"3f1a2b64-8c05-4e7d-9a11-5b0c2d6e7f80\""))
            assertTrue(body.contains("\"language\":\"en-GB\""))
            assertTrue(body.contains("\"capturedTimeZoneId\":\"America/Halifax\""))
            assertTrue(body.contains("\"capturedUtcOffsetSeconds\":-10800"))
            assertTrue(body.contains("Content-Disposition: form-data; name=\"audio\"; filename=\"${audio.name}\""))
            assertTrue(body.contains("Content-Type: audio/wav"))
            assertTrue(body.contains("RIFF-invented"))
        } finally {
            audio.delete()
        }
    }

    @Test
    fun create_voice_omits_absent_optionals_from_the_note_part() {
        val note = NotesClient.voiceNoteBody(
            VoiceNoteBody(id = "k", text = "", capturedAt = "2026-07-13T09:15:00.000Z", surface = "android-app"),
            Files.createTempFile("voice", ".wav").toFile(),
            "audio/wav",
        ).part(0)
        val buffer = okio.Buffer().also { note.body.writeTo(it) }
        assertEquals(setOf("id", "text", "capturedAt", "surface"), OmnesisJson.parseToJsonElement(buffer.readUtf8()).jsonObject.keys)
    }

    @Test
    fun create_voice_refusals_keep_their_status_and_code() = runTest {
        val audio = Files.createTempFile("voice", ".wav").toFile()
        val note = VoiceNoteBody(id = "k", text = "", capturedAt = "2026-07-13T09:15:00.000Z", surface = "android-app")
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"Not found"}"""))
        server.enqueue(
            MockResponse().setResponseCode(409)
                .setBody("""{"error":"Gateway dictation is switched off.","code":"DICTATION_DISABLED"}"""),
        )
        server.enqueue(
            MockResponse().setResponseCode(503)
                .setBody("""{"error":"No transcriber model can run.","code":"TRANSCRIBER_UNAVAILABLE"}"""),
        )
        try {
            client().createVoice(note, audio, "audio/wav")
            fail("expected NotFound")
        } catch (_: GatewayException.NotFound) {
        }
        for ((status, code) in listOf(409 to "DICTATION_DISABLED", 503 to "TRANSCRIBER_UNAVAILABLE")) {
            try {
                client().createVoice(note, audio, "audio/wav")
                fail("expected ServerError $status")
            } catch (e: GatewayException.ServerError) {
                assertEquals(status, e.status)
                assertEquals(code, e.code)
            }
        }
        audio.delete()
    }

    @Test
    fun voice_uploads_outlast_the_ordinary_api_timeout() {
        assertTrue(NotesClient.VOICE_UPLOAD_TIMEOUT.seconds > 30)
    }
    @Test
    fun history_decodes_receipt_and_preserves_opaque_cursor() = runTest {
        val entry = entryJson.trim().dropLast(1) + """, "transcription":"pending", "agent":{"state":"done","receipt":{"text":"Task added.","changes":[{"text":"Water plants","taskId":"task-1","undoSeq":42}]}}}"""
        server.enqueue(MockResponse().setBody("""{"entries":[$entry],"pageInfo":{"hasMore":true,"nextCursor":"next+/=","limit":25}}"""))
        val result = client().history("cursor+/=")
        assertEquals("next+/=", result.pageInfo.nextCursor)
        assertEquals("Task added.", result.entries.single().agent?.receipt?.text)
        assertEquals(42L, result.entries.single().agent?.receipt?.changes?.single()?.undoSeq)
        val request = server.takeRequest()
        assertEquals("cursor+/=", request.requestUrl?.queryParameter("cursor"))
        assertEquals("no-store", request.getHeader("Cache-Control"))
    }

    @Test
    fun edit_and_delete_encode_note_id_as_one_segment() = runTest {
        server.enqueue(MockResponse().setBody(entryJson))
        client().edit("note/one", "Updated thought")
        val edit = server.takeRequest()
        assertEquals("PATCH", edit.method)
        assertEquals("/notes/note%2Fone", edit.path)
        assertEquals("Updated thought", OmnesisJson.parseToJsonElement(edit.body.readUtf8()).jsonObject["text"]?.jsonPrimitive?.content)
        server.enqueue(MockResponse().setResponseCode(204))
        client().delete("note/one")
        assertEquals("/notes/note%2Fone", server.takeRequest().path)
    }


    @Test
    fun transcribeCapturePassesTheRecordingLanguageAsAHint() = runTest {
        val audio = Files.createTempFile("capture-language", ".m4a").toFile()
        try {
            audio.writeBytes(byteArrayOf(4, 5, 6))
            server.enqueue(MockResponse().setBody("""{"available":true,"text":"Example note"}"""))
            assertEquals("Example note", client().transcribeCapture(audio, "audio/mp4", locale = "en_GB"))
            val request = server.takeRequest()
            assertEquals("/watch/capture/transcribe?language=en", request.path)
            assertEquals("audio/mp4", request.getHeader("Content-Type"))
        } finally { audio.delete() }
    }

    @Test
    fun transcribeCaptureKeepsTheLanguageOnTheLegacyEndpoint() = runTest {
        val audio = Files.createTempFile("capture-language-legacy", ".m4a").toFile()
        try {
            audio.writeBytes(byteArrayOf(4, 5, 6))
            server.enqueue(MockResponse().setResponseCode(404).setBody("Not found"))
            server.enqueue(MockResponse().setBody("""{"available":false}"""))
            assertNull(client().transcribeCapture(audio, "audio/mp4", locale = "fr-FR"))
            assertEquals("/watch/capture/transcribe?language=fr", server.takeRequest().path)
            assertEquals("/inference/transcribe?language=fr", server.takeRequest().path)
        } finally { audio.delete() }
    }

    @Test
    fun transcriptionLanguageReadsOnlyAPlainLanguageSubtag() {
        assertEquals("en", NotesClient.transcriptionLanguage("en-GB"))
        assertEquals("pt", NotesClient.transcriptionLanguage("PT_br"))
        assertEquals("yue", NotesClient.transcriptionLanguage("yue"))
        assertNull(NotesClient.transcriptionLanguage(null))
        assertNull(NotesClient.transcriptionLanguage(""))
        assertNull(NotesClient.transcriptionLanguage("e1-GB"))
    }
}
