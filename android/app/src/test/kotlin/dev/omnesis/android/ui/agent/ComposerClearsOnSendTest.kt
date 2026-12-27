// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import android.os.Looper
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.client.AgentClient
import dev.omnesis.android.transport.client.AgentEventSource
import dev.omnesis.android.transport.http.GatewayHttp
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The first message of a chat moves the screen from the landing page to the transcript, which
 * builds a second composer while the gateway has yet to answer. That composer opens empty; only
 * a message the gateway refused comes back into it.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h720dp-xxhdpi")
class ComposerClearsOnSendTest {
    @get:Rule val compose = createComposeRule()

    private val question = "When does the marathon entry close?"
    private val sessionAnswer = CountDownLatch(1)
    private lateinit var server: MockWebServer
    private lateinit var coordinator: AgentCoordinator

    @Before fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.path == "/agent/sessions") sessionAnswer.await(10, TimeUnit.SECONDS)
                return MockResponse().setResponseCode(503).setBody("{}")
            }
        }
        server.start()
        val http = OkHttpClient()
        val base = server.url("/").toString()
        coordinator = AgentCoordinator()
        coordinator.attachForTesting(
            AgentClient(GatewayHttp(http, base, "tok")),
            AgentEventSource(http, base, "tok"),
            AgentCoordinator.UiState(hasClient = true),
        )
    }

    @After fun tearDown() {
        sessionAnswer.countDown()
        coordinator.teardown()
        server.shutdown()
    }

    @Test fun theFirstMessageLeavesTheComposerAndComesBackOnlyWhenRefused() {
        compose.setContent {
            val state by coordinator.state.collectAsState()
            OmnesisTheme(darkTheme = false) {
                AgentContent(
                    state = state,
                    catalog = SourceCatalog(),
                    onOpenMenu = {},
                    onSend = { text, command -> coordinator.send(text, command?.deepResearch ?: false) },
                    onStop = {},
                    onRetry = {},
                    onNewConversation = {},
                    onFlushEphemeral = {},
                    onOpenDocument = {},
                    onAckSendRejected = coordinator::ackSendRejected,
                    onDraftChanged = coordinator::updateDraft,
                    onDraftSubmitted = coordinator::finishDraftSubmission,
                )
            }
        }
        compose.onNodeWithTag("agentComposer").performTextInput(question)
        compose.onNodeWithTag("agentSendButton").performClick()
        compose.waitForIdle()

        compose.onNodeWithText(question).assertIsDisplayed()
        compose.onNodeWithTag("agentComposer").assertTextEquals("")

        sessionAnswer.countDown()
        compose.waitUntil(5_000) {
            // The refusal resumes the coordinator on the main looper, which only runs when idled.
            shadowOf(Looper.getMainLooper()).idle()
            coordinator.state.value.chat.turns.isEmpty()
        }
        compose.waitForIdle()
        compose.onNodeWithTag("agentComposer").assertTextEquals(question)
    }
}
