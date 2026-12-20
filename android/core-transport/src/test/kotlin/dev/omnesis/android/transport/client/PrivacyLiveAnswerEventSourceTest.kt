// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerBegin
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerDone
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerMessages
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerTranscript
import dev.omnesis.android.transport.sse.SSEFrame
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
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
 * Wire contract for a running answer's live agent transcript: the feed's events, the gateways that
 * have nothing to offer, and how each event changes the transcript. All fixture data is invented.
 */
class PrivacyLiveAnswerEventSourceTest {
    private lateinit var server: MockWebServer

    @Before fun setUp() { server = MockWebServer(); server.start() }

    @After fun tearDown() { server.shutdown() }

    private fun source() = PrivacyLiveAnswerEventSource(OkHttpClient(), server.url("/").toString(), "tok")

    private fun follow(taskId: String = "task_example") = runBlocking {
        withTimeout(5_000) { source().follow(taskId).toList() }
    }

    private fun message(text: String): JsonElement = buildJsonObject {
        put("role", JsonPrimitive("assistant"))
        put("text", JsonPrimitive(text))
    }

    private fun texts(transcript: PrivacyLiveAnswerTranscript?) =
        transcript?.messages?.map { it.jsonObject.getValue("text").jsonPrimitive.content }

    @Test fun `follows the live feed until it is done`() {
        val useSearch = """{"kind":"tool_use","toolCallId":"call_1","tool":"search","args":{"query":"marathon plan"}}"""
        val searchResult = """{"kind":"tool_result","toolCallId":"call_1","result":{"kind":"search.results"}}"""
        server.enqueue(
            MockResponse().setHeader("Content-Type", "text/event-stream").setBody(
                "event: snapshot\ndata: {\"taskId\":\"task_example\",\"state\":\"running\",\"startedAt\":1796700000000," +
                    "\"finishedAt\":null,\"provider\":null,\"model\":null,\"messages\":[],\"omittedParts\":0}\n\n" +
                    "event: begin\ndata: {\"provider\":\"example-provider\",\"model\":\"example-model\"}\n\n" +
                    "event: beat\ndata: {}\n\n" +
                    "event: messages\ndata: {\"from\":0,\"messages\":[{\"role\":\"assistant\",\"parts\":[$useSearch]}]," +
                    "\"omittedParts\":0}\n\n" +
                    "event: a-future-event\ndata: {}\n\n" +
                    "event: messages\ndata: {\"from\":1,\"messages\":[{\"role\":\"user\",\"parts\":[$searchResult]}]," +
                    "\"omittedParts\":2}\n\n" +
                    "event: done\ndata: {\"finishedAt\":1796700009000}\n\n" +
                    "event: messages\ndata: {\"from\":0,\"messages\":[],\"omittedParts\":0}\n\n",
            ),
        )

        val events = follow()

        val request = server.takeRequest()
        assertEquals("/admin/privacy/answers/task_example/live/events", request.path)
        assertEquals("Bearer tok", request.getHeader("Authorization"))
        assertEquals("text/event-stream", request.getHeader("Accept"))
        assertEquals(5, events.size)
        val snapshot = (events[0] as PrivacyLiveAnswerEvent.Snapshot).transcript
        assertEquals("task_example", snapshot.taskId)
        assertNull(snapshot.model)
        assertEquals(
            PrivacyLiveAnswerEvent.Begin(PrivacyLiveAnswerBegin("example-provider", "example-model")),
            events[1],
        )
        val first = (events[2] as PrivacyLiveAnswerEvent.Messages).change
        assertEquals(0, first.from)
        val part = first.messages.single().jsonObject.getValue("parts").jsonArray.single().jsonObject
        assertEquals("search", part.getValue("tool").jsonPrimitive.content)
        val second = (events[3] as PrivacyLiveAnswerEvent.Messages).change
        assertEquals(1, second.from)
        assertEquals(2, second.omittedParts)
        assertEquals(PrivacyLiveAnswerEvent.Done(PrivacyLiveAnswerDone(1796700009000)), events[4])
    }

    @Test fun `a task id is one path segment`() {
        server.enqueue(MockResponse().setResponseCode(404))

        follow("task/with spaces")

        assertEquals("/admin/privacy/answers/task%2Fwith%20spaces/live/events", server.takeRequest().path)
    }

    @Test fun `a gateway that holds nothing for the task is unavailable, not an error`() {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"No answer is being drafted for this task."}"""))

        assertEquals(listOf(PrivacyLiveAnswerEvent.Unavailable), follow())
    }

    @Test fun `a gateway with no room for another feed is unavailable, not an error`() {
        server.enqueue(
            MockResponse().setResponseCode(503).setHeader("Retry-After", "10")
                .setBody("""{"code":"too-many-streams","error":"Too many answer streams are open on this gateway."}"""),
        )

        assertEquals(listOf(PrivacyLiveAnswerEvent.Unavailable), follow())
    }

    @Test fun `any other refusal fails the feed`() {
        server.enqueue(MockResponse().setResponseCode(500))

        try {
            follow()
            fail("expected the feed to fail")
        } catch (error: GatewayException.ServerError) {
            assertEquals(500, error.status)
        }
    }

    @Test fun `a feed that ends without done completes`() {
        server.enqueue(
            MockResponse().setHeader("Content-Type", "text/event-stream")
                .setBody("event: snapshot\ndata: {\"taskId\":\"task_example\"}\n\n"),
        )

        val events = follow()

        assertEquals(1, events.size)
        assertTrue(events.single() is PrivacyLiveAnswerEvent.Snapshot)
    }

    @Test fun `a frame this build cannot read is skipped`() {
        assertNull(privacyLiveAnswerEventOf(SSEFrame(data = "not json", id = null, event = "messages")))
        assertNull(privacyLiveAnswerEventOf(SSEFrame(data = "{}", id = null, event = "beat")))
        // Fields a newer gateway adds never fail the frame.
        val begin = privacyLiveAnswerEventOf(
            SSEFrame(
                data = """{"provider":"example-provider","model":"example-model","effort":"high"}""",
                id = null,
                event = "begin",
            ),
        )
        assertEquals(PrivacyLiveAnswerEvent.Begin(PrivacyLiveAnswerBegin("example-provider", "example-model")), begin)
    }

    @Test fun `a snapshot replaces the transcript and begin names its model`() {
        val stale = PrivacyLiveAnswerTranscript(taskId = "task_example", messages = listOf(message("stale")))
        val fresh = PrivacyLiveAnswerTranscript(taskId = "task_example", messages = listOf(message("one")))

        val snapshot = reducePrivacyLiveAnswer(stale, PrivacyLiveAnswerEvent.Snapshot(fresh))
        val begun = reducePrivacyLiveAnswer(
            snapshot,
            PrivacyLiveAnswerEvent.Begin(PrivacyLiveAnswerBegin("example-provider", "example-model")),
        )

        assertEquals(fresh, snapshot)
        assertEquals("example-provider", begun?.provider)
        assertEquals("example-model", begun?.model)
        assertEquals(listOf("one"), texts(begun))
    }

    @Test fun `messages replace the tail from an index, growing or shrinking the list`() {
        fun change(from: Int, vararg texts: String, omitted: Int = 0) = PrivacyLiveAnswerEvent.Messages(
            PrivacyLiveAnswerMessages(from = from, messages = texts.map(::message), omittedParts = omitted),
        )
        var transcript: PrivacyLiveAnswerTranscript? = PrivacyLiveAnswerTranscript(taskId = "task_example")

        transcript = reducePrivacyLiveAnswer(transcript, change(0, "one", "two"))
        assertEquals(listOf("one", "two"), texts(transcript))

        // The last message grew and another followed.
        transcript = reducePrivacyLiveAnswer(transcript, change(1, "two, longer", "three", omitted = 4))
        assertEquals(listOf("one", "two, longer", "three"), texts(transcript))
        assertEquals(4, transcript?.omittedParts)

        // The tail went away.
        transcript = reducePrivacyLiveAnswer(transcript, change(1))
        assertEquals(listOf("one"), texts(transcript))
        assertEquals(0, transcript?.omittedParts)

        // An index past the end appends; a negative one replaces everything.
        transcript = reducePrivacyLiveAnswer(transcript, change(7, "four"))
        assertEquals(listOf("one", "four"), texts(transcript))
        transcript = reducePrivacyLiveAnswer(transcript, change(-1, "only"))
        assertEquals(listOf("only"), texts(transcript))
    }

    @Test fun `done marks the transcript finished and unavailable drops it`() {
        val running = PrivacyLiveAnswerTranscript(taskId = "task_example", messages = listOf(message("one")))

        val done = reducePrivacyLiveAnswer(running, PrivacyLiveAnswerEvent.Done(PrivacyLiveAnswerDone(1796700009000)))

        assertEquals("done", done?.state)
        assertEquals(1796700009000, done?.finishedAt)
        assertEquals(listOf("one"), texts(done))
        assertNull(reducePrivacyLiveAnswer(running, PrivacyLiveAnswerEvent.Unavailable))
    }

    @Test fun `a change with no snapshot before it has nothing to apply to`() {
        assertNull(reducePrivacyLiveAnswer(null, PrivacyLiveAnswerEvent.Begin(PrivacyLiveAnswerBegin("p", "m"))))
        assertNull(
            reducePrivacyLiveAnswer(
                null,
                PrivacyLiveAnswerEvent.Messages(PrivacyLiveAnswerMessages(messages = listOf(message("one")))),
            ),
        )
        assertNull(reducePrivacyLiveAnswer(null, PrivacyLiveAnswerEvent.Done(PrivacyLiveAnswerDone(1))))
    }
}
