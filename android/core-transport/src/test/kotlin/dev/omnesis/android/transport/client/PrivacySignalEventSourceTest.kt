// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.sse.SSEFrame
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PrivacySignalEventSourceTest {
    @Test fun readyAnswersAndWatchesRefreshButOtherTopicsAndMalformedFramesDoNot() {
        assertEquals(PrivacySignal.READY, privacySignalOf(SSEFrame("{}", null, "ready")))
        assertEquals(PrivacySignal.ANSWERS, privacySignalOf(SSEFrame("""{"topic":"answers"}""", null, "changed")))
        assertEquals(PrivacySignal.WATCHES, privacySignalOf(SSEFrame("""{"topic":"watches"}""", null, "changed")))
        assertNull(privacySignalOf(SSEFrame("""{"topic":"devices"}""", null, "changed")))
        assertNull(privacySignalOf(SSEFrame("{}", null, "beat")))
        assertNull(privacySignalOf(SSEFrame("malformed", null, "changed")))
    }

    @Test fun streamRefreshesOnReadyAnswerAndWatchChangesAndCarriesAdminCredential() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(MockResponse().setHeader("Content-Type", "text/event-stream").setBody(
                "event: ready\ndata: {}\n\nevent: beat\ndata: {}\n\n" +
                    "event: changed\ndata: {\"topic\":\"devices\"}\n\n" +
                    "event: changed\ndata: {\"topic\":\"answers\"}\n\n" +
                    "event: changed\ndata: {\"topic\":\"watches\"}\n\n",
            ))
            val source = PrivacySignalEventSource(OkHttpClient(), server.url("/").toString(), "test-token")
            val updates = withTimeout(5_000) { source.changes().toList() }
            assertEquals(listOf(PrivacySignal.READY, PrivacySignal.ANSWERS, PrivacySignal.WATCHES), updates)
            val request = server.takeRequest()
            assertEquals("/portal/api/signals", request.path)
            assertEquals("Bearer test-token", request.getHeader("Authorization"))
            assertEquals("identity", request.getHeader("Accept-Encoding"))
        } finally { server.shutdown() }
    }
}
