// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.transport.dto.RecordingChunk
import dev.omnesis.android.transport.dto.RecordingDetail
import dev.omnesis.android.transport.dto.RecordingOverview
import dev.omnesis.android.transport.dto.RecordingParticipantDto
import dev.omnesis.android.transport.dto.RecordingSpeakerDto
import dev.omnesis.android.transport.dto.RecordingSuggestion
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Saying who spoke on a recording's page. All names are invented. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class RecordingSpeakersUiTest {
    @get:Rule val compose = createComposeRule()

    private val sarah = RecordingSuggestion("person:p2", "person", "p2", "Sarah Mendez", evidence = "Kitchen planning")
    private val state = RecordingSpeakersUiState(
        load = RecordingSpeakersUiState.Load.Loaded,
        speakers = listOf(RecordingSpeakerDto(1, personId = "p1", name = "David Lin"), RecordingSpeakerDto(2)),
        participants = listOf(RecordingParticipantDto("name:ines", null, "Ines")),
    )
    private val asked = mutableListOf<String>()

    private fun page(state: RecordingSpeakersUiState, status: String) {
        val recording = RecordingOverview("r1", "Kitchen plans", 0, 600_000, state = "done")
        val page = RecordingPageUiState(
            detail = RecordingDetail(recording, listOf(RecordingChunk(0, 0, 600_000, status = status))),
            suggestions = mapOf(0 to listOf(sarah)),
        )
        compose.setContent {
            MaterialTheme {
                RecordingSpeakersContent(
                    state = state, onRetry = {}, onChoosePerson = { asked += "choose $it" }, onRemovePresent = { asked += "remove $it" }, page = page,
                )
            }
        }
    }

    @Test fun aSpeakerOpensFromItsWholeRow() {
        page(state, "transcribed")
        speaker(1).assertHasClickAction().assert(opens("Change…")).performScrollTo().performClick()
        speaker(2).assertHasClickAction().assert(opens("Choose who…")).performScrollTo().performClick()
        compose.onNodeWithContentDescription("Remove Ines").performScrollTo().performClick()
        assertEquals(listOf("choose 1", "choose 2", "remove name:ines"), asked)
    }

    private fun speaker(number: Int) = compose.onNodeWithTag("recording-speaker-$number")

    private fun opens(label: String) =
        SemanticsMatcher("opens with $label") { it.config.getOrNull(SemanticsActions.OnClick)?.label == label }

    @Test fun thePageNamesNobodyTheCalendarOnlySuggests() {
        page(state, "transcribed")
        compose.onAllNodesWithText("Sarah Mendez").assertCountEquals(0)
    }

    @Test fun partsShowOnlyWhenOneHasNoTranscript() {
        page(state, "transcribed")
        compose.onNodeWithText("Parts without a transcript").assertDoesNotExist()
    }

    @Test fun aPartWithoutATranscriptIsListed() {
        page(state, "failed")
        compose.onNodeWithText("Parts without a transcript").performScrollTo().assertExists()
    }

    @Test fun aRefusedChangeIsToldOnItsOwnSpeaker() {
        page(state.copy(message = "The change could not be saved. Try again.", messageAbout = 2, saving = setOf(1)), "transcribed")
        compose.onNodeWithText("The change could not be saved. Try again.").performScrollTo().assertExists()
        speaker(1).assertIsNotEnabled()
        speaker(2).assertIsEnabled()
    }

    private fun picker(query: String, speaker: RecordingSpeakerDto? = null) = compose.setContent {
        MaterialTheme {
            PersonPickerContent(
                PersonPickerState(2, query = query, searching = false),
                onQueryChange = {}, onPick = {}, onUseName = { asked += "name $it" },
                suggestions = listOf(sarah), onPickSuggestion = { asked += "take ${it.name}" }, onDismissSuggestion = { asked += "dismiss ${it.name}" },
                speaker = speaker, onThisIsMe = { asked += "self" }, onRemoveName = { asked += "clear" },
            )
        }
    }

    @Test fun thePickerOffersWhoWasOnTheCalendar() {
        picker("")
        compose.onNodeWithText("Sarah Mendez").performClick()
        compose.onNodeWithContentDescription("Dismiss Sarah Mendez").performClick()
        assertEquals(listOf("take Sarah Mendez", "dismiss Sarah Mendez"), asked)
    }

    @Test fun aNamedVoiceCanBeTheOwnersOrLoseItsName() {
        picker("", RecordingSpeakerDto(1, personId = "p1", name = "David Lin"))
        compose.onNodeWithText("This is me").performClick()
        compose.onNodeWithText("Remove name").performClick()
        assertEquals(listOf("self", "clear"), asked)
    }

    @Test fun theOwnersOwnVoiceOnlyLosesItsName() {
        picker("", RecordingSpeakerDto(1, isSelf = true))
        compose.onNodeWithText("This is me").assertDoesNotExist()
        compose.onNodeWithText("Remove name").assertExists()
    }

    @Test fun anUnnamedVoiceHasNoNameToRemove() {
        picker("", RecordingSpeakerDto(2))
        compose.onNodeWithText("This is me").assertExists()
        compose.onNodeWithText("Remove name").assertDoesNotExist()
    }

    @Test fun aTypedNameCanBeUsedAsItIs() {
        picker(" Uncle Theo ")
        compose.onNodeWithText("Sarah Mendez").assertDoesNotExist()
        compose.onNodeWithTag("recording-use-name").performClick()
        assertEquals(listOf("name Uncle Theo"), asked)
    }

    @Test fun peopleAlreadyThereAreNotSuggestedAgain() {
        val page = RecordingPageUiState(suggestions = mapOf(0 to listOf(sarah)))
        assertEquals(listOf(sarah), page.suggestedFor(2, state))
        val named = state.copy(participants = listOf(RecordingParticipantDto("person:p2", "p2", "Sarah Mendez")))
        assertEquals(emptyList<RecordingSuggestion>(), page.suggestedFor(2, named))
    }
}
