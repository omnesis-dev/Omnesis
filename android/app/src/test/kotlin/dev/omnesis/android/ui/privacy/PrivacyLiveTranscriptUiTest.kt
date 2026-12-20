// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.PrivacyExchangePresentation
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerTranscript
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The exchange spine while its answer's agent transcript is followed live. All data is invented. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h1600dp-xxhdpi")
class PrivacyLiveTranscriptUiTest {
    @get:Rule val compose = createComposeRule()

    private val running = PrivacyExchangePresentation(
        taskId = "task_example",
        question = "When is the invented review?",
        status = "running",
        outcome = "checking",
    )

    private val begun = PrivacyLiveAnswerTranscript(
        taskId = "task_example",
        provider = "example-provider",
        model = "example-model",
    )

    private val searching = begun.copy(
        messages = listOf(
            buildJsonObject {
                put("role", JsonPrimitive("assistant"))
                put(
                    "parts",
                    buildJsonArray {
                        add(
                            buildJsonObject {
                                put("kind", JsonPrimitive("tool_use"))
                                put("toolCallId", JsonPrimitive("call_example"))
                                put("tool", JsonPrimitive("search_many"))
                                put(
                                    "args",
                                    buildJsonObject {
                                        put(
                                            "queries",
                                            buildJsonArray {
                                                add(
                                                    buildJsonObject {
                                                        put("query", JsonPrimitive("quarterly review date"))
                                                    },
                                                )
                                            },
                                        )
                                    },
                                )
                            },
                        )
                    },
                )
            },
        ),
    )

    private fun dots() = compose.onAllNodesWithContentDescription("Attempt in progress", useUnmergedTree = true)

    @Test
    fun the_running_attempt_appears_grows_and_gives_way_to_the_stored_transcript() {
        val exchange = mutableStateOf(running)
        val live = mutableStateOf<PrivacyLiveAnswerTranscript?>(null)
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme {
                    PrivacyExchangeSpine(exchange.value, events = emptyList(), liveTranscript = live.value)
                }
            }
        }
        // Nothing live yet: the screen reads as it does against a gateway without live transcripts.
        compose.onAllNodesWithText("Agent transcript").assertCountEquals(0)
        dots().assertCountEquals(0)

        compose.runOnIdle { live.value = begun.copy(provider = null, model = null) }
        compose.onAllNodesWithText("Agent transcript").assertCountEquals(0)

        compose.runOnIdle { live.value = begun }
        compose.onAllNodesWithText("Agent transcript").assertCountEquals(1)
        compose.onAllNodesWithText("Attempt 1 · example-provider / example-model").assertCountEquals(1)
        compose.onAllNodesWithText("Waiting for the first step…").assertCountEquals(1)
        dots().assertCountEquals(1)

        compose.runOnIdle { live.value = searching }
        compose.onAllNodesWithText("Waiting for the first step…").assertCountEquals(0)
        compose.onAllNodesWithText("quarterly review date", substring = true).assertCountEquals(1)
        compose.onAllNodesWithText("Running…").assertCountEquals(1)
        compose.onAllNodesWithText("No result").assertCountEquals(0)

        compose.onNodeWithText("Attempt 1 · example-provider / example-model").performClick()
        compose.onAllNodesWithText("Running…").assertCountEquals(0)
        dots().assertCountEquals(1)

        // The answer is no longer being drafted: a live transcript still held is not shown.
        compose.runOnIdle { exchange.value = running.copy(status = "pending", outcome = "needs_review") }
        compose.onAllNodesWithText("Agent transcript").assertCountEquals(0)
        dots().assertCountEquals(0)
    }
}
