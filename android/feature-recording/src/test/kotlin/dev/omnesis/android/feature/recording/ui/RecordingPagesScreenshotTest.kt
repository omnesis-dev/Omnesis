// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingPlayback
import dev.omnesis.android.feature.recording.RecordingTimeline
import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.KnownVoicesStatus
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.RecordingChunk
import dev.omnesis.android.transport.dto.RecordingChunkCountsDto
import dev.omnesis.android.transport.dto.RecordingConversation
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingParticipantDto
import dev.omnesis.android.transport.dto.RecordingRestoreReview
import dev.omnesis.android.transport.dto.RecordingSpeakerDto
import dev.omnesis.android.transport.dto.RecordingSuggestion
import dev.omnesis.android.transport.dto.SelfVoiceProfile
import dev.omnesis.android.transport.dto.SelfVoiceStatus
import java.time.Instant
import java.util.TimeZone
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Render-review screenshots of one recording's page (its audio, conversations, suggestions and
 * parts), the voices the gateway recognises, enrolling one, and the check of recordings after a
 * restore, light + dark. All fixture data is invented (privacy rule).
 *
 *   ./gradlew :feature-recording:recordRoborazziDebug   ->   feature-recording/src/test/roborazzi/
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class RecordingPagesScreenshotTest {
    private val zone = TimeZone.getDefault()

    @Before fun setUp() = TimeZone.setDefault(TimeZone.getTimeZone("UTC"))

    @After fun tearDown() = TimeZone.setDefault(zone)

    private fun capture(name: String, body: @Composable () -> Unit) {
        for (dark in listOf(false, true)) {
            captureRoboImage(filePath = "src/test/roborazzi/${name}_${if (dark) "dark" else "light"}.png") {
                CompositionLocalProvider(LocalInspectionMode provides true) {
                    OmnesisTheme(darkTheme = dark) { body() }
                }
            }
        }
    }

    // One recording

    private val start = Instant.parse("2030-03-17T10:00:00Z").toEpochMilli()
    private fun after(minutes: Int) = start + minutes * 60_000L

    private val review = RecordingDetail(
        RecordingOverview(
            id = "r1",
            title = "Kitchen plans with David",
            startedAt = start,
            durationMs = 37 * 60_000L,
            state = "done",
            chunkCount = 5,
            chunks = RecordingChunkCountsDto(received = 4, failed = 1),
            documentId = "d1",
        ),
        listOf(
            RecordingChunk(0, after(0), 600_000, audio = true, audioDeletedAt = after(7 * 1440)),
            RecordingChunk(1, after(10), 600_000, interrupted = true, audio = true, audioDeletedAt = after(7 * 1440)),
            RecordingChunk(2, after(20), 600_000, status = "failed"),
            RecordingChunk(3, after(30), 420_000, status = "silent"),
        ),
    )

    private val sarah = RecordingSuggestion("person:p2", "person", "p2", "Sarah Mendez", evidence = "Kitchen planning")

    private val reviewPage = RecordingPageUiState(
        detail = review,
        suggestions = mapOf(0 to listOf(sarah, RecordingSuggestion("title:k", "title", title = "Kitchen planning"))),
    )

    private val speakers = RecordingSpeakersUiState(
        title = "Kitchen plans with David",
        load = RecordingSpeakersUiState.Load.Loaded,
        speakers = listOf(
            RecordingSpeakerDto(1, isSelf = true, talkMs = 840_000, samples = listOf("If we move the sink we keep the window."), selfMatched = true),
            RecordingSpeakerDto(2, personId = "p1", name = "David Lin", talkMs = 1_140_000, voiceMatched = true),
            RecordingSpeakerDto(3, talkMs = 190_000, samples = listOf("Shall I put the kettle on?")),
        ),
        participants = listOf(RecordingParticipantDto("name:ines", null, "Ines")),
    )

    @Composable
    private fun page(state: RecordingSpeakersUiState, page: RecordingPageUiState, playback: RecordingPlayback = RecordingPlayback()) =
        RecordingSpeakersContent(
            state = state, onRetry = {}, onSetSelf = {}, onChoosePerson = {}, onClear = {},
            page = page, playback = playback,
        )

    @Test fun page() = capture("recording_page") {
        page(speakers, reviewPage, RecordingPlayback(RecordingTimeline.of(review), RecordingPlayback.Phase.PLAYING, 725_000))
    }

    /** The lower half of the page: who else was there, and what has no transcript. */
    @Test @Config(sdk = [34], qualifiers = "w411dp-h2200dp-xxhdpi")
    fun wholePage() = capture("recording_page_whole") {
        page(
            speakers,
            reviewPage.copy(failure = RecordingText.Words(R.string.recording_delete_failed)),
            RecordingPlayback(RecordingTimeline.of(review), failure = RecordingPlayback.Failure.Gone),
        )
    }

    @Test @Config(sdk = [34], qualifiers = "w411dp-h2600dp-xxhdpi", fontScale = 1.6f)
    fun largeText() = capture("recording_page_large_text") { page(speakers, reviewPage) }

    @Test fun dayPage() = capture("recording_page_day") {
        val day = RecordingOverview(
            "r2", "All day, 17 March", start, 4 * 3_600_000L, state = "recording",
            chunks = RecordingChunkCountsDto(received = 52, pending = 2),
            conversations = listOf(
                RecordingConversation(1, "Breakfast", titled = true, after(10), after(30), documentId = "d2"),
                RecordingConversation(2, "12:30", startedAt = after(150), endedAt = after(190), documentId = "d3"),
            ),
            reviewRequired = true,
        )
        page(
            RecordingSpeakersUiState(
                title = day.title,
                load = RecordingSpeakersUiState.Load.Loaded,
                speakers = listOf(
                    RecordingSpeakerDto(1, isSelf = true, talkMs = 300_000, conversation = 1),
                    RecordingSpeakerDto(2, talkMs = 90_000, samples = listOf("Is there any jam left?"), conversation = 1),
                ),
            ),
            RecordingPageUiState(
                detail = RecordingDetail(day),
                suggestions = mapOf(2 to listOf(RecordingSuggestion("title:g", "title", title = "Garden committee"))),
            ),
        )
    }

    // Voices

    private val enrolled = RecordingVoicesUiState(
        mine = SelfVoiceStatus(
            profile = SelfVoiceProfile("phone", "This phone", start, 31_000),
            profiles = listOf(
                SelfVoiceProfile("phone", "This phone", start, 31_000),
                SelfVoiceProfile("tablet", "Studio tablet", start, 26_000, current = false),
            ),
        ),
        known = KnownVoicesStatus(
            voices = listOf(
                KnownVoice("v1", "p2", "Sarah Mendez", start),
                KnownVoice("v2", name = "Uncle Theo", enrolledAt = start, current = false),
            ),
        ),
        thisDevice = "phone",
        loaded = true,
    )

    @Composable
    private fun voices(state: RecordingVoicesUiState) = RecordingVoicesContent(state, onEnrol = {}, onAdd = {}, onDelete = {})

    @Test fun voices() = capture("recording_voices") { voices(enrolled) }

    @Test fun voicesNotReady() = capture("recording_voices_not_ready") {
        voices(enrolled.copy(mine = SelfVoiceStatus(ready = false), known = KnownVoicesStatus(ready = false)))
    }

    @Test fun voicesNotOffered() = capture("recording_voices_off") { voices(RecordingVoicesUiState(loaded = true)) }

    @Composable
    private fun enrolment(state: RecordingVoicesUiState, enrolment: VoiceEnrolment = VoiceEnrolment.Mine) =
        VoiceEnrolmentContent(
            state.copy(enrolling = enrolment), enrolment,
            onRecord = {}, onStop = {}, onPick = {}, onOpenSettings = {},
        )

    @Test fun enrolment() = capture("recording_voice_enrol") { enrolment(enrolled) }

    @Test fun enrolmentOfSomeoneElse() = capture("recording_voice_enrol_other") {
        enrolment(
            enrolled.copy(
                failure = RecordingText.Words(R.string.recording_voice_too_short, listOf("Only 6 seconds of speech were heard.")),
            ),
            VoiceEnrolment.Other(NewParticipant.Name("Uncle Theo"), "Uncle Theo", voiceId = "v2"),
        )
    }

    @Test fun enrolmentWithoutMicrophone() = capture("recording_voice_enrol_denied") { enrolment(enrolled.copy(micDenied = true)) }

    // After a restore

    private val restore = RecordingRestoreUiState(
        review = RecordingRestoreReview(true, true, 7, "local/whisper-large", "local", "example"),
        verified = true,
    )

    @Composable
    private fun restored(state: RecordingRestoreUiState) =
        RecordingRestoreReviewContent(state, onCheck = {}, onAcknowledge = {}, onResume = {}, onOpenModels = {})

    @Test fun restoreReady() = capture("recording_restore_ready") { restored(restore.copy(acknowledged = true)) }

    @Test fun restoreNeedsModel() = capture("recording_restore_needs_model") {
        restored(
            restore.copy(
                review = restore.review?.copy(transcriberAssignment = null, keepAudioDays = 0),
                failure = RecordingText.Words(R.string.recording_restore_changed),
            ),
        )
    }

    @Test fun restoreDone() = capture("recording_restore_done") {
        restored(restore.copy(review = restore.review?.copy(reviewRequired = false), resumed = true))
    }

    @Test fun restoreNotice() = capture("recording_restore_notice") {
        Box(Modifier.fillMaxWidth().background(OmTheme.colors.bgPrimary).padding(OmSpacing.lg)) {
            RecordingRestoreNotice(onReview = {}, onDismiss = {})
        }
    }
}
