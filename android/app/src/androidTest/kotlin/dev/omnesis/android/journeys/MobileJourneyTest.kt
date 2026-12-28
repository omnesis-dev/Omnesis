// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import android.Manifest
import android.content.Intent
import android.os.Build
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import dev.omnesis.android.DebugPairingSeed
import dev.omnesis.android.MainActivity
import java.io.File
import java.util.UUID
import java.util.regex.Pattern
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.rules.TestRule
import org.junit.runner.RunWith

/**
 * The app's main journeys, driven the way a person drives them — launch, tap,
 * type, read what appears — against a real synthetic gateway.
 *
 * `scripts/run-mobile-journeys.sh android` boots the gateway (the `e2e-minimal`
 * universe, with the replay agent standing in for a model) and runs this class
 * on an emulator. The test orchestrator clears the app's data before every
 * journey, so each one starts from a fresh install: pairing drives the pairing
 * screen, and the others pair through the DEBUG launch seam with a code of
 * their own, so one broken journey does not cascade into the rest.
 *
 * The data the journeys look for is invented: the Granola note "Acme Q3
 * Planning" in `evals/universes/e2e-minimal/` and the replayed
 * `temporal-recall` scenario in `evals/universes/default/agent-demos/`.
 */
@RunWith(AndroidJUnit4::class)
@LargeTest
class MobileJourneyTest {
    private val compose: ComposeTestRule = createEmptyComposeRule()

    @get:Rule
    val rules: TestRule = RuleChain
        .outerRule(notificationPermission())
        .around(JourneyFailureCapture(compose))
        .around(compose)

    private val gateway = JourneyGateway.fromInstrumentationArguments()
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private var scenario: ActivityScenario<MainActivity>? = null

    @After
    fun closeApp() {
        scenario?.close()
    }

    /**
     * Onboarding → pairing screen → decline the camera → paste the QR payload
     * the gateway minted → confirm the host → phone setup's "You're connected"
     * page, and the gateway lists the new phone.
     */
    @Test
    fun pairingWithTheGatewaysPayload() {
        val deviceName = "Journey Android ${UUID.randomUUID().toString().take(8)}"
        val pairing = gateway.mintPairing(deviceName)
        scenario = ActivityScenario.launch(MainActivity::class.java)

        // The scanner asks for the camera first; a person pairing by code declines.
        // The permission controller's package differs between AOSP and Google images.
        // A tap that lands while the launch splash is still leaving the screen is
        // dropped, so it is repeated while onboarding is still showing. Once the
        // pairing screen is up, the request can take several seconds to appear.
        val denySelector = By.res(Pattern.compile(".*permissioncontroller:id/permission_deny_button"))
        var deny: androidx.test.uiautomator.UiObject2? = null
        tap("onboarding.pair")
        // The pairing screen opens on its entry, beside the cloud account sign-in; direct
        // pairing starts at its scanner row, tapped below once it is on screen.
        val deadline = System.currentTimeMillis() + PAIRING_TIMEOUT_MS
        while (deny == null && System.currentTimeMillis() < deadline) {
            // A stalled system app's "isn't responding" dialog can cover the
            // request; waiting on it is the emulator's business, not the app's.
            device.findObject(By.res("android", "aerr_wait"))?.click()
            deny = device.wait(Until.findObject(denySelector), 5_000)
            for (tag in listOf("onboarding.pair", "pairing.entry.scan")) {
                if (deny == null && onScreen(hasTestTag(tag))) compose.onAllNodesWithTag(tag).onFirst().performClick()
            }
        }
        checkNotNull(deny) { "the pairing screen never asked for the camera" }.click()
        tap("pairing.manual")
        waitForTag("pairing.pasteJSON.field")
        compose.onNodeWithTag("pairing.pasteJSON.field").performTextInput(pairing.payload)
        tap("pairing.pasteJSON.submit")

        waitFor(hasText(gateway.hostAndPort), "the confirmation sheet never named ${gateway.hostAndPort}")
        tap("pairing.confirm")

        waitFor(hasText("Connection verified"), "pairing never reached phone setup's connected page", PAIRING_TIMEOUT_MS)
        assertTrue("the gateway does not list $deviceName", gateway.hasDevice(deviceName, "android"))

        skipPhoneSetup()
        waitForTag("agentComposer")
    }

    /** Menu → Search → type a query → the matching document is listed. */
    @Test
    fun searchListsAMatchingDocument() {
        launchPaired()
        search(DOCUMENT_TITLE)
        waitFor(searchResult(DOCUMENT_TITLE), "searching for \"$DOCUMENT_TITLE\" did not list the document")
    }

    /** Search → tap a result → the document opens with its content. */
    @Test
    fun openingASearchResultShowsTheDocument() {
        launchPaired()
        search(DOCUMENT_TITLE)
        waitFor(hasScrollToNodeAction(), "the search results list never appeared")
        // Ranking can put the matching row outside the visible viewport.
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(searchResult(DOCUMENT_TITLE))
        compose.onAllNodes(searchResult(DOCUMENT_TITLE)).onFirst().assertIsDisplayed().performClick()
        // The result row's snippet quotes the same line, so the match must
        // come from outside the results list: from the opened document.
        waitFor(
            hasText(DOCUMENT_LINE, substring = true) and !hasTestTag("search.result"),
            "the opened document does not show \"$DOCUMENT_LINE\"",
        )
    }

    /**
     * Ask screen → type a question → send → the agent's answer streams in. The
     * gateway's replay backend answers from a recorded scenario, so no model runs.
     */
    @Test
    fun askingTheAgentShowsItsAnswer() {
        launchPaired()
        waitForTag("agentComposer")
        compose.onNodeWithTag("agentComposer").performTextInput(AGENT_QUESTION)
        tap("agentSendButton")
        waitFor(hasText(AGENT_ANSWER, substring = true), "the agent's answer did not mention \"$AGENT_ANSWER\"", AGENT_TIMEOUT_MS)
    }

    /**
     * Settings → airplane mode → the row says the phone is offline, without asking
     * to pair again → airplane mode off → connected on the same pairing, well inside
     * the backoff the outage earned. Real radios on a real emulator: this is the one
     * place the system's network callback and the socket are exercised together.
     */
    @Test
    fun losingTheNetworkRecoversWithoutPairingAgain() {
        launchPaired()
        tap("menu.toggle")
        tap("menu.settings")
        waitFor(hasText("Connected"), "Settings never showed the live connection", PAIRING_TIMEOUT_MS)

        try {
            setAirplaneMode(true)
            waitFor(hasText("Waiting for network"), "losing the network did not read as offline", PAIRING_TIMEOUT_MS)
            assertFalse(
                "being offline must not suggest pairing again",
                onScreen(hasText("re-pair using", substring = true)),
            )
            // Long enough for the ladder to reach a wait the reconnect below must not sit out.
            Thread.sleep(OFFLINE_SOAK_MS)
        } finally {
            setAirplaneMode(false)
        }
        waitFor(hasText("Connected"), "the app did not reconnect on the same pairing", RECONNECT_TIMEOUT_MS)
    }

    /** Share from another UID, including duplicate ClipData grants and an unsupported archive. */
    @Test
    fun aMixedShareBecomesOneSearchableNoteWithNoRetainedImage() {
        launchPaired()
        waitForTag("agentComposer")
        val annotation = "Check workshop details ${UUID.randomUUID().toString().take(8)}"
        val testPackage = InstrumentationRegistry.getInstrumentation().context.packageName
        checkNotNull(scenario).onActivity {
            it.startActivity(Intent().setClassName(testPackage, JourneyShareSender::class.java.name))
        }
        waitFor(hasText("Guide.pdf"), "the temporary PDF grant was not readable")
        waitFor(hasText("Schedule.png"), "the temporary image grant was not readable")
        waitFor(hasText("Skipped 1 ", substring = true), "the archive was not skipped")
        waitForTag("share.preview")
        compose.onNodeWithText("Keep original on gateway").performScrollTo().performClick()
        compose.onNodeWithText("Add a note (optional)").performScrollTo().performTextInput(annotation)
        compose.onNodeWithText("Save").performClick()
        val saveError = hasText("Could not queue this share", substring = true)
        waitFor(hasTestTag("agentComposer") or saveError, "saving never returned to the app")
        assertFalse("the mixed share could not be queued", onScreen(saveError))

        val (id, items) = awaitShare(annotation)
        assertEquals(listOf("application/pdf", "image/jpeg"), items.map { it.getValue("mimeType").jsonPrimitive.content })
        assertTrue(items.first().getValue("text").jsonPrimitive.content.contains("Willowglassworkshop"))
        assertEquals(2, items.map { it.getValue("documentId").jsonPrimitive.content }.distinct().size)
        assertEquals(200, gateway.originalStatus(id, 0))
        assertEquals("false", items.last().getValue("hasOriginal").jsonPrimitive.content)
        assertEquals(404, gateway.originalStatus(id, 1))
        compose.waitUntil(PAIRING_TIMEOUT_MS) { gateway.indexedNoteTitle("Willowglassworkshop") != null }
        tap("menu.toggle")
        tap("menu.notes")
        waitFor(hasText(annotation), "the saved share never appeared in Notes")
        waitForTag("share.item.1")
        waitFor(hasText("Schedule.jpg", substring = true), "the history row omitted the image")
        // The merged row's center can fall on the PDF link. Tap the annotation itself.
        compose.onNodeWithText(annotation, useUnmergedTree = true).performClick()
        waitFor(hasText("Your note"), "the annotation did not open the note detail")
        waitFor(hasText("Schedule.jpg", substring = true), "the receipt omitted the image")
        waitForTag("share.item.0")
        compose.onNodeWithTag("share.item.0").performScrollTo().performClick()
        waitFor(hasText("Willowglassworkshop", substring = true), "the PDF document omitted extracted text")
    }

    /** Drive the platform chooser. Android may open the sole matching target directly. */
    @Test
    fun cancellingAShareDiscardsTheDraftAndTheAnnotation() {
        launchPaired()
        waitForTag("agentComposer")
        val annotation = "Cancelled share ${UUID.randomUUID()}"
        checkNotNull(scenario).onActivity {
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").setPackage(it.packageName)
                .putExtra(Intent.EXTRA_TEXT, "A line from a workshop guide")
            it.startActivity(Intent.createChooser(send, null))
        }
        compose.waitUntil(STEP_TIMEOUT_MS) {
            if (onScreen(hasText("Save to Omnesis"))) true
            else {
                device.findObject(By.text("Omnesis"))?.click()
                false
            }
        }
        waitFor(hasText("Add a note (optional)"), "the chooser did not pass through the excerpt")
        compose.onNodeWithText("Add a note (optional)").performTextInput(annotation)
        compose.onNodeWithContentDescription("Cancel").performClick()
        waitForTag("agentComposer")
        compose.waitUntil(STEP_TIMEOUT_MS) { shareFiles("draft").isEmpty() }
        assertTrue(shareFiles("pending").isEmpty())
        assertTrue(gateway.notesWithAnnotation(annotation).isEmpty())
    }

    @Test
    fun aLinkSavedOfflineUploadsOnceAfterReconnect() {
        launchPaired()
        tap("menu.toggle")
        tap("menu.settings")
        waitFor(hasText("Connected"), "Settings never connected", PAIRING_TIMEOUT_MS)
        val term = "Frostglass${UUID.randomUUID().toString().take(8)}"
        val annotation = "Revisit $term"
        val url = "https://127.0.0.1:18051/guide"
        val id = try {
            setAirplaneMode(true)
            waitFor(hasText("Waiting for network"), "Settings never went offline", PAIRING_TIMEOUT_MS)
            checkNotNull(scenario).onActivity {
                it.startActivity(Intent(Intent.ACTION_SEND).setType("text/plain").setPackage(it.packageName)
                    .putExtra(Intent.EXTRA_TEXT, url))
            }
            waitFor(hasText(url), "the link never reached the share composer")
            compose.onNodeWithText("Full content").performScrollTo().performClick()
            compose.onNodeWithText("Link only").performClick()
            compose.onNodeWithText("Add a note (optional)").performScrollTo().performTextInput(annotation)
            compose.onNodeWithText("Save").performClick()
            compose.waitUntil(STEP_TIMEOUT_MS) { shareFiles("pending").size == 1 }
            shareFiles("pending").single().name
        } finally {
            setAirplaneMode(false)
        }
        waitFor(hasText("Connected"), "Settings did not reconnect", PAIRING_TIMEOUT_MS)
        val (savedId, items) = awaitShare(annotation)
        assertEquals(id, savedId)
        assertEquals(url, items.single().getValue("url").jsonPrimitive.content)
        assertEquals("ready", items.single().getValue("status").jsonPrimitive.content)
        // A note is searchable through its day document. Its title is the day and
        // only the first 240 characters of the matching chunk appear in Search.
        compose.waitUntil(PAIRING_TIMEOUT_MS) { gateway.indexedNoteTitle(term) != null }
        val title = checkNotNull(gateway.indexedNoteTitle(term))
        compose.onNodeWithText("Done").performClick()
        waitForTag("agentComposer")
        search(term)
        waitFor(searchResult(title), "search did not list the day containing the shared note")
    }

    private fun shareFiles(directory: String): List<File> {
        val root = InstrumentationRegistry.getInstrumentation().targetContext.noBackupFilesDir
        return File(root, "shared-notes/$directory").listFiles()?.toList().orEmpty()
    }

    private fun awaitShare(annotation: String): Pair<String, List<JsonObject>> {
        compose.waitUntil(PAIRING_TIMEOUT_MS) {
            shareFiles("pending").isEmpty() && gateway.notesWithAnnotation(annotation).isNotEmpty()
        }
        val id = gateway.notesWithAnnotation(annotation).single()
        compose.waitUntil(PAIRING_TIMEOUT_MS) { gateway.finalShareReceipt(id) != null }
        return id to checkNotNull(gateway.finalShareReceipt(id))
    }

    /**
     * Settings → Language → Français → the app restarts its screen in French → back to
     * the phone's own language. The system applies the choice, so only a device shows it.
     */
    @Test
    fun choosingALanguageChangesTheApp() {
        launchPaired()
        tap("menu.toggle")
        tap("menu.settings")
        scrollToAndTap("Language")
        scrollToAndTap("Français")
        waitFor(hasText("Langue") and hasText("Français"), "Settings did not turn French with French as the choice")
        scrollToAndTap("Langue")
        scrollToAndTap("Auto")
        waitFor(hasText("Language") and hasText("Auto"), "Settings did not return to the phone's language")
    }

    /**
     * Menu → Sources → a source another device hosts → Remove whole source → the page confirms it →
     * back, and the list no longer has it, first as a source and then as one being removed.
     */
    @Test
    fun removingASourceConfirmsItAndTakesItOffTheList() {
        assertTrue("the gateway has no $REMOVED_SOURCE to remove", gateway.hasSource(REMOVED_SOURCE))
        launchPaired()
        tap("menu.toggle")
        tap("menu.sources")
        val account = hasText(REMOVED_ACCOUNT, substring = true)
        waitFor(hasScrollToNodeAction(), "the list of sources never appeared")
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(account)
        compose.onAllNodes(account).onFirst().performClick()
        scrollToAndTap("Remove whole source")
        waitFor(hasText("Remove whole source?"), "removing a source did not ask first")
        // The page's own row, under the sheet, has the same words.
        compose.onAllNodes(hasText("Remove whole source") and hasClickAction()).onLast().performClick()
        waitFor(hasText("was removed", substring = true), "nothing confirmed that the source was removed")
        assertFalse("the gateway still lists $REMOVED_SOURCE", gateway.hasSource(REMOVED_SOURCE))
        compose.onNodeWithText("Back to sources").performClick()
        waitFor(hasScrollToNodeAction(), "the list of sources did not come back")
        val list = compose.onNode(hasScrollToNodeAction())
        assertTrue("the removed source is still listed", runCatching { list.performScrollToNode(account) }.isFailure)
        compose.waitUntil(REMOVAL_TIMEOUT_MS) {
            runCatching { list.performScrollToNode(hasText("Removing")) }.isFailure
        }
    }

    // --- steps ---

    private fun scrollToAndTap(text: String) {
        waitFor(hasText(text), "\"$text\" never appeared")
        compose.onAllNodes(hasText(text)).onFirst().performScrollTo().performClick()
    }

    private fun setAirplaneMode(enabled: Boolean) {
        device.executeShellCommand("cmd connectivity airplane-mode ${if (enabled) "enable" else "disable"}")
    }

    /**
     * Launches the app paired through the DEBUG seam, which runs the real code exchange. The
     * seed is handed over in the app's own process, where this instrumentation runs.
     */
    private fun launchPaired() {
        val pairing = gateway.mintPairing("Journey Android ${UUID.randomUUID().toString().take(8)}")
        DebugPairingSeed.offer(gateway.url, pairing.code, gateway.fingerprint)
        val intent = Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java)
        scenario = ActivityScenario.launch(intent)
        waitFor(hasText("Connection verified"), "the seeded pairing never reached phone setup", PAIRING_TIMEOUT_MS)
        skipPhoneSetup()
    }

    private fun skipPhoneSetup() {
        tap("phoneSetup.choose")
        tap("phoneSetup.skip")
    }

    private fun search(query: String) {
        tap("menu.toggle")
        tap("menu.search")
        waitForTag("search.field")
        compose.onNodeWithTag("search.field").performTextInput(query)
        compose.onNodeWithTag("search.field").performImeAction()
    }

    private fun searchResult(title: String): SemanticsMatcher =
        hasTestTag("search.result") and hasText(title, substring = true)

    private fun tap(tag: String) {
        waitForTag(tag)
        compose.onAllNodesWithTag(tag).onFirst().performClick()
    }

    private fun waitForTag(tag: String) = waitFor(hasTestTag(tag), "$tag never appeared")

    /**
     * Waits until a node matching [matcher] is on screen. While a system window
     * such as a permission dialog covers the app there is no Compose hierarchy to
     * search, which counts as "not yet" rather than as a failure.
     */
    private fun waitFor(matcher: SemanticsMatcher, failure: String, timeoutMs: Long = STEP_TIMEOUT_MS) {
        try {
            compose.waitUntil(timeoutMs) { onScreen(matcher) }
        } catch (timeout: androidx.compose.ui.test.ComposeTimeoutException) {
            throw AssertionError(failure, timeout)
        }
    }

    private fun onScreen(matcher: SemanticsMatcher): Boolean =
        runCatching { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false)

    private fun notificationPermission(): TestRule =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            GrantPermissionRule.grant(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            RuleChain.emptyRuleChain()
        }

    private companion object {
        const val DOCUMENT_TITLE = "Acme Q3 Planning"
        const val DOCUMENT_LINE = "Draft the migration plan by Friday"
        const val AGENT_QUESTION = "Where was I on September 2?"
        const val AGENT_ANSWER = "Studio Northstar"
        const val REMOVED_ACCOUNT = "7000000"
        const val REMOVED_SOURCE = "strava-activities:$REMOVED_ACCOUNT"
        const val REMOVAL_TIMEOUT_MS = 90_000L
        const val STEP_TIMEOUT_MS = 30_000L
        const val PAIRING_TIMEOUT_MS = 60_000L
        const val OFFLINE_SOAK_MS = 40_000L

        // Well under the 30s backoff the soak earned, on top of the radios coming back.
        const val RECONNECT_TIMEOUT_MS = 25_000L
        const val AGENT_TIMEOUT_MS = 60_000L
    }
}
