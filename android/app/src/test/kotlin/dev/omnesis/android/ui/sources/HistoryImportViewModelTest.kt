// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.lifecycle.SavedStateHandle
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.HistoryImportEvent
import dev.omnesis.android.transport.dto.HistoryImportStarted
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class HistoryImportViewModelTest {
    private val dispatcher = StandardTestDispatcher()

    @Before fun setup() = Dispatchers.setMain(dispatcher)
    @After fun cleanup() = Dispatchers.resetMain()

    private class Gateway : HistoryImportGateway {
        val events = Channel<HistoryImportEvent>(Channel.UNLIMITED)
        val followed = mutableListOf<String>()
        val cancelled = mutableListOf<String>()
        var startFailure: Exception? = null
        var cancelFailure: Exception? = null
        var unknown = false

        override suspend fun start(sourceId: String, values: Map<String, String>): HistoryImportStarted {
            startFailure?.let { throw it }
            return HistoryImportStarted("flow-1", "studio")
        }

        override fun follow(sourceId: String, flowId: String): Flow<HistoryImportEvent> {
            followed += flowId
            return if (unknown) flow { throw GatewayException.NotFound() } else events.receiveAsFlow()
        }

        override suspend fun cancel(sourceId: String, flowId: String) {
            cancelFailure?.let { throw it }
            cancelled += flowId
        }
    }

    private fun Gateway.imports(device: () -> String? = { "dev-phone" }) = HistoryImports(this, device)

    private fun handle(vararg extra: Pair<String, Any?>) = SavedStateHandle(mapOf("id" to "notes:local", *extra))

    @Test
    fun an_import_runs_to_its_counts() = runTest(dispatcher) {
        val gateway = Gateway()
        val vm = HistoryImportViewModel(gateway.imports(), handle())
        vm.start(mapOf("path" to "/backups/maya"))
        runCurrent()
        val step = HistoryImportEvent.Progress("Reading", 5, 20, null)
        gateway.events.send(step)
        runCurrent()
        assertEquals(HistoryImportPhase.Running(step), vm.phase.value)
        gateway.events.send(HistoryImportEvent.Finished(true, 12, 7, 1, null))
        runCurrent()
        assertEquals(HistoryImportPhase.Done(12, 7, 1), vm.phase.value)
        vm.reset()
        assertEquals(HistoryImportPhase.Form, vm.phase.value)
    }

    @Test
    fun an_import_that_does_not_start_says_what_the_gateway_said() = runTest(dispatcher) {
        val gateway = Gateway().apply { startFailure = GatewayException.ServerError(409, "The folder does not exist", "CONFLICT") }
        val vm = HistoryImportViewModel(gateway.imports(), handle())
        vm.start(emptyMap())
        runCurrent()
        assertEquals(HistoryImportPhase.Failed(HistoryImportPhase.Reason.Said("The folder does not exist")), vm.phase.value)
    }

    @Test
    fun an_app_that_was_closed_follows_the_import_it_started() = runTest(dispatcher) {
        val gateway = Gateway()
        val saved = handle()
        HistoryImportViewModel(gateway.imports(), saved).start(emptyMap())
        runCurrent()
        val back = HistoryImportViewModel(gateway.imports(), saved)
        runCurrent()
        assertTrue(back.phase.value is HistoryImportPhase.Running)
        assertEquals(listOf("flow-1", "flow-1"), gateway.followed)
    }

    @Test
    fun leaving_the_source_and_coming_back_finds_its_import_where_it_stands() = runTest(dispatcher) {
        val gateway = Gateway()
        val imports = gateway.imports()
        HistoryImportViewModel(imports, handle()).start(emptyMap())
        runCurrent()
        val step = HistoryImportEvent.Progress("Reading", 5, 20, null)
        gateway.events.send(step)
        runCurrent()
        val back = HistoryImportViewModel(imports, handle())
        assertEquals(HistoryImportPhase.Running(step), back.phase.value)
        runCurrent()
        assertEquals(listOf("flow-1"), gateway.followed)
        assertEquals(HistoryImportPhase.Form, HistoryImportViewModel(imports, SavedStateHandle(mapOf("id" to "mail:local"))).phase.value)
    }

    @Test
    fun pairing_with_another_gateway_forgets_the_imports_of_the_one_before() = runTest(dispatcher) {
        var device = "dev-phone"
        val imports = Gateway().imports { device }
        HistoryImportViewModel(imports, handle()).start(emptyMap())
        runCurrent()
        device = "dev-phone-2"
        assertEquals(HistoryImportPhase.Form, HistoryImportViewModel(imports, handle()).phase.value)
    }

    @Test
    fun an_import_the_gateway_forgot_is_not_called_a_failure() = runTest(dispatcher) {
        val vm = HistoryImportViewModel(Gateway().apply { unknown = true }.imports(), handle())
        vm.start(emptyMap())
        runCurrent()
        assertEquals(HistoryImportPhase.Failed(HistoryImportPhase.Reason.Unknown), vm.phase.value)
    }

    @Test
    fun cancelling_ends_the_import_and_a_refused_cancel_leaves_it_running() = runTest(dispatcher) {
        val gateway = Gateway().apply { cancelFailure = GatewayException.ServerError(503, "offline", "OFFLINE") }
        val vm = HistoryImportViewModel(gateway.imports(), handle())
        vm.start(emptyMap())
        runCurrent()
        vm.cancel()
        runCurrent()
        assertEquals(HistoryImportPhase.Running(), vm.phase.value)
        gateway.cancelFailure = null
        vm.cancel()
        runCurrent()
        assertEquals(listOf("flow-1"), gateway.cancelled)
        assertEquals(HistoryImportPhase.Failed(HistoryImportPhase.Reason.Cancelled), vm.phase.value)
    }
}
