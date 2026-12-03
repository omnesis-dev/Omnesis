// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.tasks

import dev.omnesis.android.transport.client.TaskAction
import dev.omnesis.android.transport.client.TasksClient
import dev.omnesis.android.transport.http.GatewayHttp
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test

class TaskCaptureOwnershipTest {
    @Test fun deferredCompletionNeverResolvesAReplacementClient() = runTest {
        val a = MockWebServer().also { it.start() }
        val b = MockWebServer().also { it.start() }
        try {
            var current = true
            val action = capturedTaskAction(TasksClient(GatewayHttp(OkHttpClient(), a.url("/"), "invented-token"))) { current }
            current = false
            val error = runCatching { action("invented-task", TaskAction.Complete("An invented completion note")) }.exceptionOrNull()
            assertTrue(error is IllegalStateException)
            assertEquals(0, a.requestCount)
            assertEquals(0, b.requestCount)
        } finally { a.shutdown(); b.shutdown() }
    }

    @Test fun completionKeepsItsTransportAndRejectsAnAckAfterPairingRetires() = runTest {
        val a = MockWebServer().also { it.start() }
        val b = MockWebServer().also { it.start() }
        try {
            val current = java.util.concurrent.atomic.AtomicBoolean(true)
            val action = capturedTaskAction(TasksClient(GatewayHttp(OkHttpClient(), a.url("/"), "invented-token"))) { current.get() }
            a.enqueue(MockResponse().setBody("{}").setBodyDelay(400, TimeUnit.MILLISECONDS))
            val result = async(Dispatchers.IO) { runCatching { action("invented-task", TaskAction.Complete("An invented completion note")) } }
            withContext(Dispatchers.IO) { assertNotNull(a.takeRequest(5, TimeUnit.SECONDS)) }
            current.set(false)
            assertTrue(result.await().exceptionOrNull() is IllegalStateException)
            assertEquals(1, a.requestCount)
            assertEquals(0, b.requestCount)
        } finally { a.shutdown(); b.shutdown() }
    }
}
