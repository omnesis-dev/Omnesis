// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.lifecycle.SavedStateHandle
import dev.omnesis.android.feature.recording.ChunkSpeech
import dev.omnesis.android.feature.recording.FakeRecordingLibrary
import dev.omnesis.android.feature.recording.InMemoryRecordingOutbox
import dev.omnesis.android.feature.recording.OutboxSession
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingAudioOutput
import dev.omnesis.android.feature.recording.RecordingController
import dev.omnesis.android.feature.recording.RecordingFiles
import dev.omnesis.android.feature.recording.RecordingLibraryProvider
import dev.omnesis.android.feature.recording.SpeechVerdict
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.RecordingConversation
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingSuggestion
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RecordingPageViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val library = FakeRecordingLibrary()
    private val outbox = InMemoryRecordingOutbox()
    private val files = RecordingFiles(Files.createTempDirectory("recordings").toFile())
    private val controller = RecordingController(
        outbox = outbox,
        files = files,
        onWorkQueued = {},
        speechCheck = { ChunkSpeech(SpeechVerdict.Speech, speechAtEnd = false) },
        ownerKey = { "test-owner" },
    )

    private object Silence : RecordingAudioOutput {
        override val currentPosition = 0L
        override fun play(audio: ByteArray, offset: Long, onFinish: () -> Unit, onInterrupted: () -> Unit) = Unit
        override fun stop() = Unit
    }

    private val person = RecordingSuggestion("person:p1", "person", personId = "p1", name = "Sarah Mendez")
    private val title = RecordingSuggestion("title:x", "title", title = "Garden committee")

    private fun viewModel(recording: String = "r1") = RecordingPageViewModel(
        SavedStateHandle(mapOf(RecordingSpeakersViewModel.ARG_RECORDING_ID to recording)),
        RecordingLibraryProvider { library.access() },
        outbox,
        files,
        controller,
        Silence,
    )

    private fun outboxSession(id: String) = OutboxSession(
        id = id,
        title = "Plans",
        startedAt = "2030-01-02T10:00:00Z",
        startedTimeZoneId = null,
        startedUtcOffsetSeconds = null,
        language = null,
        chunkCount = 1,
        endedAt = "2030-01-02T10:01:00Z",
        created = true,
        finished = true,
        refusal = null,
    )

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        library.detail = RecordingDetail(
            RecordingOverview(
                "r1", "All day",
                conversations = listOf(RecordingConversation(1, "Breakfast", titled = true), RecordingConversation(2, "10:40")),
            ),
        )
        library.suggestions = mapOf(1 to listOf(person, title), 2 to listOf(person, title))
    }

    @After fun tearDown() = Dispatchers.resetMain()

    @Test fun suggestionsAreReadForEachConversation() = runTest(dispatcher) {
        val vm = viewModel()
        vm.refresh()
        advanceUntilIdle()
        val page = vm.state.value
        val (breakfast, second) = page.recording!!.conversations
        assertEquals(listOf(person), page.people(1))
        assertNull("the owner titled it already", page.title(breakfast))
        assertEquals(title, page.title(second))
        assertEquals("the same person once", listOf(person), page.everyoneSuggested)
    }

    @Test fun usingATitleShowsTheGatewaysAnswer() = runTest(dispatcher) {
        val vm = viewModel()
        vm.refresh()
        advanceUntilIdle()
        vm.useTitle(title, 2)
        advanceUntilIdle()
        assertEquals(listOf("title 2 Garden committee"), library.calls)
        assertEquals("Garden committee", vm.state.value.recording?.title)
        vm.dismiss(person)
        advanceUntilIdle()
        assertTrue(vm.state.value.everyoneSuggested.isEmpty())
    }

    @Test fun aGatewayWithoutTheseRoutesLeavesThePageQuiet() = runTest(dispatcher) {
        library.detail = null
        val vm = viewModel()
        vm.refresh()
        advanceUntilIdle()
        assertNull(vm.state.value.recording)
        assertNull(vm.state.value.failure)

        library.detail = RecordingDetail(RecordingOverview("r1", "Plans"))
        library.suggestions = null
        vm.refresh()
        advanceUntilIdle()
        assertEquals("Plans", vm.state.value.recording?.title)
        assertTrue(vm.state.value.everyoneSuggested.isEmpty())
    }

    @Test fun deletingAlsoDropsThePhonesCopy() = runTest(dispatcher) {
        outbox.sessionsById["r1"] = outboxSession("r1")
        val kept = File(files.sessionDir("r1").apply { mkdirs() }, "chunk.m4a").apply { writeBytes(byteArrayOf(1)) }
        library.refusal = GatewayException.NotFound()
        val vm = viewModel()
        vm.delete()
        // The files go on another thread.
        vm.state.first { it.deleted }
        assertTrue(outbox.sessionsById.isEmpty())
        assertFalse(kept.exists())
    }

    @Test fun aRefusedDeletionKeepsEverythingAndSaysSo() = runTest(dispatcher) {
        outbox.sessionsById["r1"] = outboxSession("r1")
        library.refusal = GatewayException.ServerError(500, "boom")
        val vm = viewModel()
        vm.delete()
        advanceUntilIdle()
        assertFalse(vm.state.value.deleted)
        assertEquals(RecordingText.Words(R.string.recording_delete_failed), vm.state.value.failure)
        assertEquals(setOf("r1"), outbox.sessionsById.keys)
    }

    @Test fun aRecordingStillBeingMadeIsNotDeleted() = runTest(dispatcher) {
        val active = controller.begin("Site walkthrough")!!
        val vm = viewModel(active.sessionId)
        advanceUntilIdle()
        assertTrue(vm.state.value.live)
        vm.delete()
        advanceUntilIdle()
        assertTrue(library.calls.isEmpty())
    }
}
