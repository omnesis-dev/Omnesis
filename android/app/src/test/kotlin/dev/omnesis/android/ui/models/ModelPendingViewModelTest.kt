// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.transport.client.AdminClient
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.http.GatewayHttp
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** How often what waits for each model is read, against a scripted gateway. */
class ModelPendingViewModelTest {
    private val server = MockWebServer()
    private val reads = AtomicInteger()
    private val offered = MutableStateFlow(true)

    @Volatile private var answer = MockResponse().setResponseCode(404)

    private val admin by lazy { AdminClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok")) }

    @Before fun setUp() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.path == "/admin/models/pending") reads.incrementAndGet()
                return answer
            }
        }
        server.start()
    }

    @After fun tearDown() = server.shutdown()

    private fun says(vararg roles: String) {
        answer = MockResponse().setBody("""{"roles":[${roles.joinToString(",")}]}""")
    }

    private fun role(role: String, state: String, pending: Int) = """{"role":"$role","state":"$state","pending":$pending,"unit":"document"}"""

    private suspend fun ModelPendingViewModel.until(condition: (Map<String, ModelPending>) -> Boolean) =
        withTimeout(10_000) { state.first(condition) }

    private suspend fun untilRead(times: Int) = withTimeout(10_000) { while (reads.get() < times) delay(5) }

    /** A wait no test reaches the end of. */
    private val never = 600_000L

    @Test fun a_gateway_that_does_not_count_is_never_asked() = runBlocking {
        offered.value = false
        says(role("embedder", "working", 4))
        val vm = ModelPendingViewModel({ admin }, offered, busyPollMs = 1, idlePollMs = 1)
        val following = launch { vm.follow() }
        delay(200)
        assertEquals(0, reads.get())
        assertTrue(vm.state.value.isEmpty())

        offered.value = true
        vm.until { it["embedder"]?.pending == 4 }
        offered.value = false
        vm.until { it.isEmpty() }
        following.cancel()
    }

    @Test fun work_under_way_is_read_often_and_a_failed_read_keeps_the_last_answer() = runBlocking {
        says(role("embedder", "working", 4), role("agent", "working", 9), role("dreamer", "working", 9))
        val vm = ModelPendingViewModel({ admin }, offered, busyPollMs = 5, idlePollMs = never)
        val following = launch { vm.follow() }
        assertEquals("other roles are left out", setOf("embedder"), vm.until { it.isNotEmpty() }.keys)

        answer = MockResponse().setResponseCode(500)
        untilRead(reads.get() + 3)
        assertEquals(4, vm.state.value["embedder"]?.pending)

        says(role("embedder", "working", 2))
        vm.until { it["embedder"]?.pending == 2 }
        following.cancel()
    }

    @Test fun paused_and_idle_work_is_read_now_and_then() = runBlocking {
        says(role("embedder", "paused", 4), role("ocr", "idle", 0))
        val vm = ModelPendingViewModel({ admin }, offered, busyPollMs = 1, idlePollMs = never)
        val following = launch { vm.follow() }
        vm.until { it.size == 2 }
        delay(200)
        assertEquals(1, reads.get())
        following.cancel()
    }
}
