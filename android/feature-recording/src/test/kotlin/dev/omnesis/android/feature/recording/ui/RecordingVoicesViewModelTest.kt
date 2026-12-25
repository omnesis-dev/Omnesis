// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import dev.omnesis.android.feature.recording.FakeRecordingLibrary
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingLibraryProvider
import dev.omnesis.android.feature.recording.RecordingSessionProvider
import dev.omnesis.android.feature.recording.VoiceClipRecorder
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.client.VoiceClip
import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.KnownVoicesStatus
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.SelfVoiceProfile
import dev.omnesis.android.transport.dto.SelfVoiceStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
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
class RecordingVoicesViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val library = FakeRecordingLibrary().apply {
        mine = SelfVoiceStatus(minSpeechMs = 15_000)
        known = KnownVoicesStatus(voices = listOf(KnownVoice("v1", name = "Uncle Theo")))
    }

    private class Microphone : VoiceClipRecorder {
        var opens = true
        var clip: VoiceClip? = VoiceClip(byteArrayOf(1, 2, 3), "voice.m4a", "audio/mp4")
        var open = false

        override fun start(onInterrupted: () -> Unit): Boolean = opens.also { open = it }
        override fun finish(): VoiceClip? = clip.also { open = false }
        override fun cancel() {
            open = false
        }
    }

    private val microphone = Microphone()

    private fun TestScope.viewModel() =
        RecordingVoicesViewModel(RecordingLibraryProvider { library.access() }, RecordingSessionProvider { null }, microphone)
            .also { advanceUntilIdle() }

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    @Test fun voicesAreOfferedOnlyWhereTheGatewayMatchesThem() = runTest(dispatcher) {
        assertTrue(viewModel().state.value.offered)
        library.mine = SelfVoiceStatus(setting = "off")
        // A gateway without the route.
        library.known = null
        val state = viewModel().state.value
        assertTrue(state.loaded)
        assertFalse(state.offered)
    }

    @Test fun readingAloudEnrolsTheVoiceOfThisPhone() = runTest(dispatcher) {
        val vm = viewModel()
        vm.enrol(VoiceEnrolment.Mine)
        assertEquals(15, vm.state.value.minSpeechSeconds)
        vm.onMicPermission(true)
        assertTrue(microphone.open)
        vm.stopAndSend()
        advanceUntilIdle()
        assertEquals(listOf("enrol mine 3"), library.calls)
        assertNull(vm.state.value.enrolling)
        assertEquals("phone", vm.state.value.mine?.profile?.deviceId)
        assertTrue("this phone's own is not listed among the others", vm.state.value.elsewhere.isEmpty())
    }

    @Test fun anInterruptedOrRefusedReadingSendsNothing() = runTest(dispatcher) {
        val vm = viewModel()
        vm.enrol(VoiceEnrolment.Mine)
        vm.onMicPermission(false)
        assertTrue(vm.state.value.micDenied)
        vm.onMicPermission(true)
        vm.interrupted()
        assertFalse(microphone.open)
        assertEquals(RecordingText.Words(R.string.recording_voice_interrupted), vm.state.value.failure)
        vm.stopAndSend()
        vm.sendPicked(VoiceClip(ByteArray(RecordingVoicesViewModel.MAX_CLIP_BYTES + 1), "voice.wav", "audio/wav"))
        assertEquals(RecordingText.Words(R.string.recording_voice_file_too_large), vm.state.value.failure)
        advanceUntilIdle()
        assertTrue(library.calls.isEmpty())
    }

    @Test fun tooShortAReadingStaysOnThePassageAndSaysWhy() = runTest(dispatcher) {
        val vm = viewModel()
        val again = VoiceEnrolment.Other(NewParticipant.Name("Uncle Theo"), "Uncle Theo", voiceId = "v1")
        vm.enrol(again)
        library.refusal = GatewayException.ServerError(422, "Only 6 seconds of speech were heard.", "VOICE_TOO_SHORT")
        vm.sendPicked(microphone.clip)
        advanceUntilIdle()
        assertEquals(again, vm.state.value.enrolling)
        assertEquals(
            RecordingText.Words(R.string.recording_voice_too_short, listOf("Only 6 seconds of speech were heard.")),
            vm.state.value.failure,
        )
        vm.sendPicked(microphone.clip)
        advanceUntilIdle()
        assertEquals("the voice read again replaces its row", listOf("v1"), vm.state.value.known?.voices?.map { it.id })
    }

    @Test fun deletingNamesTheRightVoice() = runTest(dispatcher) {
        val vm = viewModel()
        listOf(
            VoiceDeletion.Mine,
            VoiceDeletion.Elsewhere(SelfVoiceProfile(deviceId = "tablet")),
            VoiceDeletion.Elsewhere(SelfVoiceProfile(deviceId = null)),
            VoiceDeletion.Known(KnownVoice("v1")),
        ).forEach {
            vm.delete(it)
            advanceUntilIdle()
        }
        assertEquals(listOf("delete mine null", "delete mine tablet", "delete mine none", "delete voice v1"), library.calls)
    }
}
