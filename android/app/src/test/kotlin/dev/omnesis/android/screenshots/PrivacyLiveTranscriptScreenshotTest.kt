// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.PrivacyAnswerAgentTrace
import dev.omnesis.android.transport.dto.PrivacyConversationDetail
import dev.omnesis.android.transport.dto.PrivacyExchangePresentation
import dev.omnesis.android.transport.dto.PrivacyExchangeWorkflow
import dev.omnesis.android.transport.dto.PrivacyExternalAgentIdentity
import dev.omnesis.android.transport.dto.PrivacyLiveAnswerTranscript
import dev.omnesis.android.ui.common.CursorPagingState
import dev.omnesis.android.ui.privacy.PrivacyAgentTranscripts
import dev.omnesis.android.ui.privacy.PrivacyExchangeDetailContent
import dev.omnesis.android.ui.privacy.PrivacyExchangeDetailUiState
import dev.omnesis.android.ui.privacy.privacyLiveAttempt
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The exchange's agent transcript while its answer is still being drafted:
 * the attempt in progress, followed live. All fixture data is invented.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PrivacyLiveTranscriptScreenshotTest {
    private val externalAgent = PrivacyExternalAgentIdentity(
        displayName = "Atlas",
        narrativeName = "Atlas",
        source = "token",
    )

    private val runningExchange = PrivacyExchangePresentation(
        taskId = "task-running-example",
        conversationId = "conversation-example",
        workflowId = "workflow-example",
        externalAgent = externalAgent,
        workflow = PrivacyExchangeWorkflow("Prepare venue update", "Prepare an invented venue update."),
        question = "When does the fictional venue desk close?",
        status = "running",
        outcome = "checking",
        createdAt = 1_782_000_030_000,
    )

    private val conversation = PrivacyConversationDetail(
        id = "conversation-example",
        workflowId = "workflow-example",
        workflowName = "Prepare venue update",
        workflowPurpose = "Prepare an invented venue update.",
        externalAgent = externalAgent,
        title = "When does the fictional venue desk close?",
        createdAt = 1_782_000_030_000,
        updatedAt = 1_782_000_030_000,
        taskCount = 1,
        latestStatus = "running",
        latestOutcome = "checking",
        workflowStatus = "active",
    )

    private fun queries(vararg queries: String) = buildJsonObject {
        put("queries", buildJsonArray { queries.forEach { add(buildJsonObject { put("query", JsonPrimitive(it)) }) } })
    }

    private fun toolUse(id: String, tool: String, args: JsonElement) = buildJsonObject {
        put("kind", JsonPrimitive("tool_use"))
        put("toolCallId", JsonPrimitive(id))
        put("tool", JsonPrimitive(tool))
        put("args", args)
    }

    private fun toolResult(id: String, result: JsonElement) = buildJsonObject {
        put("kind", JsonPrimitive("tool_result"))
        put("toolCallId", JsonPrimitive(id))
        put("result", result)
    }

    private fun message(role: String, vararg parts: JsonElement) = buildJsonObject {
        put("role", JsonPrimitive(role))
        put("parts", buildJsonArray { parts.forEach { add(it) } })
    }

    private fun docRef(id: String, title: String) = buildJsonObject {
        put("documentId", JsonPrimitive(id))
        put("sourceType", JsonPrimitive("email"))
        put("sourceId", JsonPrimitive("gmail"))
        put("title", JsonPrimitive(title))
    }

    private fun searchBatch(query: String, vararg results: JsonElement) = buildJsonObject {
        put("kind", JsonPrimitive("search.batch"))
        put(
            "items",
            buildJsonArray {
                add(
                    buildJsonObject {
                        put("kind", JsonPrimitive("search.results"))
                        put("query", JsonPrimitive(query))
                        put("results", buildJsonArray { results.forEach { add(it) } })
                    },
                )
            },
        )
    }

    /** One search has returned; a second batch and a people lookup are still out. */
    private val liveMessages = listOf(
        message("assistant", toolUse("call_example_one", "search_many", queries("venue desk opening hours"))),
        message(
            "user",
            toolResult(
                "call_example_one",
                searchBatch(
                    "venue desk opening hours",
                    docRef("doc_example_hours", "Riverside Estate visitor information"),
                    docRef("doc_example_booking", "Booking confirmation from Riverside Estate"),
                ),
            ),
        ),
        message(
            "assistant",
            toolUse("call_example_two", "search_many", queries("venue desk holiday closing time", "Riverside Estate contact")),
            toolUse("call_example_three", "lookup_people", buildJsonObject { put("name", JsonPrimitive("Maya Reeves")) }),
        ),
    )

    private val live = PrivacyLiveAnswerTranscript(
        taskId = runningExchange.taskId,
        startedAt = 1_782_000_031_000,
        provider = "example-provider",
        model = "example-model",
        messages = liveMessages,
    )

    private val storedAttempt = PrivacyAnswerAgentTrace(
        attempt = 1,
        provider = "example-provider",
        model = "example-model",
        sessionId = "session_example_one",
        messages = listOf(
            message("assistant", toolUse("call_stored_one", "search_many", queries("venue desk"))),
            message("user", toolResult("call_stored_one", searchBatch("venue desk"))),
        ),
        terminalStopReason = "error",
        createdAt = 1_782_000_030_500,
    )

    private fun capture(name: String, dark: Boolean, content: @Composable () -> Unit) {
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark, content = content)
            }
        }
    }

    @Composable
    private fun transcripts(exchange: PrivacyExchangePresentation, transcript: PrivacyLiveAnswerTranscript) {
        Box(Modifier.fillMaxSize().background(OmTheme.colors.bgPrimary).padding(OmSpacing.lg)) {
            PrivacyAgentTranscripts(
                traces = exchange.agentTraces,
                omittedAttempts = exchange.agentTraceOmittedAttempts,
                live = privacyLiveAttempt(exchange, transcript),
            )
        }
    }

    @Composable
    private fun spine(transcript: PrivacyLiveAnswerTranscript) {
        PrivacyExchangeDetailContent(
            state = PrivacyExchangeDetailUiState(
                loading = false,
                conversation = conversation,
                exchanges = listOf(runningExchange),
                exchangePaging = CursorPagingState(),
                liveTranscript = transcript,
            ),
            shown = listOf(runningExchange),
            onBack = {},
            onRetry = {},
        )
    }

    @Test
    fun privacy_answer_transcripts_live_light() = capture("privacy_answer_transcripts_live_light", false) {
        transcripts(runningExchange, live)
    }

    @Test
    fun privacy_answer_transcripts_live_dark() = capture("privacy_answer_transcripts_live_dark", true) {
        transcripts(runningExchange, live)
    }

    @Test
    fun privacy_answer_transcripts_live_after_stored_light() =
        capture("privacy_answer_transcripts_live_after_stored_light", false) {
            transcripts(runningExchange.copy(agentTraces = listOf(storedAttempt)), live.copy(omittedParts = 3))
        }

    @Test
    fun privacy_answer_transcripts_live_waiting_light() = capture("privacy_answer_transcripts_live_waiting_light", false) {
        transcripts(runningExchange, live.copy(messages = emptyList()))
    }

    @Test
    fun privacy_spine_live_transcript_light() = capture("privacy_spine_live_transcript_light", false) {
        spine(live)
    }

    @Test
    fun privacy_spine_live_transcript_dark() = capture("privacy_spine_live_transcript_dark", true) {
        spine(live)
    }
}
