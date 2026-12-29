// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.isOn
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters

/**
 * Pictures on the phone, from a gateway that does nothing with them to one that finds, describes
 * and cites them, then back to off.
 *
 * `scripts/run-mobile-journeys.sh android` gives this class a gateway of its own ([PictureStage]), with Image Understanding on.
 * The tests are one journey: they run in the order of their names, and each starts where the last
 * one left the gateway.
 */
@RunWith(AndroidJUnit4::class)
@LargeTest
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class PictureJourneyTest : JourneyTest() {
    private val stage = PictureStage.fromInstrumentationArguments()

    @Before
    fun launch() {
        gateway.deleteAllConversations()
        launchPaired()
        waitForTag("agentComposer")
    }

    @Test
    fun a_imageSearchAsksBeforePicturesLeaveTheGateway() {
        stage.holdEmbedding(true)
        openModel("Image search")
        shows("3 small copies kept. Choose a model to search them.")

        tapNode(hasText("far-pictures"))
        // Its name does not say that it reads pictures, so the page does not list it.
        typeModel("scripted-pictures")
        shows("Send small copies of your pictures to ${stage.recipient}?")
        inDialog("Cancel")
        goes("Send small copies of your pictures to")
        assertFalse("a cancelled model is in use", onScreen(hasText("0 of 3 done")))

        tapNode(useTyped)
        inDialog("Send copies and use")
        showsAll("3 pictures waiting")
        shows("0 of 3 done")
        stage.holdEmbedding(false)
        showsAll("3 pictures searchable on your gateway, from all sources")
    }

    @Test
    fun b_descriptionsCountUpAndTheOneThatFailedIsTriedAgain() {
        stage.describe(1)
        openModel("Image descriptions")
        tapNode(hasText("vision"))
        tap("model-option-vision/scripted-vision")
        shows("Use scripted-vision for image descriptions?")
        waitFor(hasTestTag("models.imageCaptions.existing") and isOn(), "the pictures already kept are left out unless asked for")
        inDialog("Use this model")

        showsAll("2 pictures waiting")
        shows("1 of 3 done")
        stage.describe()
        shows("The model could not describe 1 picture.", timeoutMs = 60_000)
        showsAll("2 pictures described")
        tapNode(hasText("Try these again"))
        showsAll("3 pictures described")
        goes("Try these again")

        stage.describe(1)
        tapNode(hasText("Describe all again"))
        shows("Describe all pictures again?")
        inDialog("Cancel")
        goes("Describe all pictures again?")
        assertFalse("Cancel described everything again", onScreen(hasText("pictures waiting", substring = true)))
        tapNode(hasText("Describe all again"))
        inDialog("Describe again")
        showsAll("2 pictures waiting")
        shows("1 of 3 done")
        shows("Each picture keeps its earlier description until the new one is written.")
        stage.describe()
        showsAll("3 pictures described")
    }

    @Test
    fun c_olderPicturesAreIncludedStoppedAndTriedAgain() {
        openModel("Image descriptions")
        tapNode(inRow(ALBUM_ROW, "Include older pictures"))
        shows("1 picture checked, 1 added")
        tapNode(inRow(ALBUM_ROW, "Stop"))
        showsAll("4 pictures described")
        tapNode(inRow(ALBUM_ROW, "Include older pictures"))
        shows("1 picture could not be fetched.")
        shows("Done. 1 picture added.")
        tapNode(inRow(ALBUM_ROW, "Try again"))
        showsAll("6 pictures described")
        assertFalse("a source with nothing left offers another try", onScreen(inRow(ALBUM_ROW, "Try again")))

        tapNode(inRow(SCANS_ROW, "Include older pictures"))
        shows("Read all of Example Scans again?")
        inDialog("Cancel")
        goes("Read all of Example Scans again?")
        assertFalse("Cancel started the reading", onScreen(hasText("Waiting to start")))
        tapNode(inRow(SCANS_ROW, "Include older pictures"))
        inDialog("Read again")
        shows("Waiting to start")
        shows("This source is read in one go and can’t be stopped.")
        assertFalse("a source read whole offers a Stop", onScreen(inRow(SCANS_ROW, "Stop")))
    }

    @Test
    fun d_theAlbumsPdfsAloneAreReadFailAreTriedAgainAndStopped() {
        openSource("Example Album")
        tapNode(hasText("Resync") and hasClickAction())
        tapNode(hasText("Only PDFs"))
        // The page's own row of that name lies under the question.
        waitFor(hasText("Resync") and hasClickAction(), "the question has no Resync button")
        compose.onAllNodes(hasText("Resync") and hasClickAction()).onLast().performClick()

        shows("It stopped before the end: The album service stopped answering.")
        shows("The PDFs already fetched are kept.")
        tapNode(hasContentDescription("Try “Only PDFs” again for Example Album"))
        shows("4 checked, 2 added")
        tapNode(hasContentDescription("Stop “Only PDFs” for Example Album"))
        goes("4 checked, 2 added")
        assertFalse("a stopped reading stayed on the page", onScreen(hasTestTag("source.contentPass.pdfs")))
    }

    @Test
    fun e_aSourceReadWholeSaysSoOnItsPage() {
        openSource("Example Scans")
        shows("Reading everything again for pictures")
        shows("This source is read in one go and can’t be stopped.")
        assertFalse("a source read whole offers a Stop", onScreen(hasContentDescription("Stop “Only pictures”", substring = true)))
    }

    @Test
    fun f_aPictureIsFoundOpenedAndCitedInAnAnswer() {
        tap("menu.toggle")
        tap("menu.search")
        type("search.field", "spoked wheels")
        compose.onAllNodes(hasTestTag("search.field")).onFirst().performImeAction()
        tapNode(hasTestTag("search.result") and hasAnyDescendantText("IMG_3002"))
        shows("Two spoked wheels lean against a brick wall.")
        shows("Written by AI (scripted-vision). It can be wrong.")

        reopen()
        type("agentComposer", "Is there a photo of a bicycle?")
        tap("agentSendButton")
        shows("This photo may show it.", timeoutMs = 60_000)
        tap("timelineStickyTab")
        shows("Two spoked wheels lean against a brick wall.")
        shows("Written by AI (scripted-vision). It can be wrong.")
    }

    @Test
    fun g_bothModelsAreTurnedOff() {
        openModel("Image descriptions")
        tapNode(hasText("Clear assignment"))
        goes("Clear assignment")
        assertFalse("a gateway that describes nothing offers to do it again", onScreen(hasText("Describe all again")))
        tapNode(modelRow("Image search"))
        tapNode(hasText("Clear assignment"))
        // Clearing leads back to the list of models.
        goes("Clear assignment")
        tapNode(modelRow("Image search"))
        shows("6 small copies kept. Choose a model to search them.")
    }

    /** Settings, Models, then the page of one role. */
    private fun openModel(role: String) {
        tap("menu.toggle")
        tap("menu.settings")
        tapNode(hasText("Models"))
        tapNode(modelRow(role))
    }

    /** The row of one role in the list of models, which takes no tap while a change is being saved. */
    private fun modelRow(role: String) = hasText(role) and hasClickAction() and isEnabled()

    private fun openSource(name: String) {
        tap("menu.toggle")
        tap("menu.sources")
        tapNode(hasText(name))
        shows("About this source")
    }

    private fun type(tag: String, text: String) {
        tap(tag)
        compose.onAllNodes(hasTestTag(tag)).onFirst().performTextInput(text)
    }

    /** Names a model of the open provider by hand, and uses it. */
    private fun typeModel(id: String) {
        val field = hasContentDescription("Model id") and hasSetTextAction()
        tapNode(field)
        compose.onAllNodes(field).onFirst().performTextInput(id)
        tapNode(useTyped)
    }

    private val useTyped = hasText("Use this model") and hasClickAction() and isEnabled()

    private fun shows(text: String, timeoutMs: Long = STEP_TIMEOUT_MS) =
        waitFor(hasText(text, substring = true), "“$text” never appeared", timeoutMs)

    /** The whole headline: "3 pictures waiting", never "3 pictures waiting for a model". */
    private fun showsAll(headline: String) = waitFor(hasText(headline), "“$headline” never appeared", STEP_TIMEOUT_MS)

    private fun goes(text: String) =
        waitUntil(STEP_TIMEOUT_MS, { "“$text” stayed" }) { !onScreen(hasText(text, substring = true)) }

    /** The page behind a question is a sheet, a dialog too, and may hold a disabled button of the same name. */
    private fun inDialog(button: String) =
        tapNode(hasText(button) and hasClickAction() and isEnabled() and hasAnyAncestor(isDialog() or isPopup()))

    private fun inRow(row: String, button: String): SemanticsMatcher = hasText(button) and hasClickAction() and hasAnyAncestor(hasTestTag(row))

    private fun hasAnyDescendantText(text: String): SemanticsMatcher =
        hasText(text, substring = true) or hasAnyDescendant(hasText(text, substring = true))

    private companion object {
        const val ALBUM_ROW = "models.olderPictures.example-album:local"
        const val SCANS_ROW = "models.olderPictures.example-scans:local"
    }
}
