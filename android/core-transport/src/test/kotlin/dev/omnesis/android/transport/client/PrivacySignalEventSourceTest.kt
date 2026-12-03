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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PrivacySignalEventSourceTest {
    @Test fun readyAndAnswersRefreshButOtherTopicsAndMalformedFramesDoNot() {
        assertTrue(privacySignalRequiresRefresh(SSEFrame("{}", null, "ready")))
        assertTrue(privacySignalRequiresRefresh(SSEFrame("""{"topic":"answers"}""", null, "changed")))
        assertFalse(privacySignalRequiresRefresh(SSEFrame("""{"topic":"devices"}""", null, "changed")))
        assertFalse(privacySignalRequiresRefresh(SSEFrame("{}", null, "beat")))
        assertFalse(privacySignalRequiresRefresh(SSEFrame("malformed", null, "changed")))
    }

    @Test fun streamRefreshesOnReadyAndAnswerChangesAndCarriesAdminCredential() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(MockResponse().setHeader("Content-Type", "text/event-stream").setBody(
                "event: ready\ndata: {}\n\nevent: beat\ndata: {}\n\n" +
                    "event: changed\ndata: {\"topic\":\"devices\"}\n\n" +
                    "event: changed\ndata: {\"topic\":\"answers\"}\n\n",
            ))
            val source = PrivacySignalEventSource(OkHttpClient(), server.url("/").toString(), "test-token")
            val updates = withTimeout(5_000) { source.changes().toList() }
            assertEquals(2, updates.size)
            val request = server.takeRequest()
            assertEquals("/portal/api/signals", request.path)
            assertEquals("Bearer test-token", request.getHeader("Authorization"))
            assertEquals("identity", request.getHeader("Accept-Encoding"))
        } finally { server.shutdown() }
    }
}
