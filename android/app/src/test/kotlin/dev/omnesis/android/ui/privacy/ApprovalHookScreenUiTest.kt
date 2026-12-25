// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import org.junit.Assert.assertTrue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.ApprovalHookSettings
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The approval hook screen: what each change confirms first, and what stays shown until it is saved. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class ApprovalHookScreenUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val asked = mutableListOf<String>()
    private val address = "https://approvals.example.org/omnesis"
    private val saved = ApprovalHookSettings(enabled = true, url = address)

    private fun show(state: ApprovalHookUiState) = compose.setContent {
        OmnesisTheme(darkTheme = false) {
            ApprovalHookContent(
                state,
                ApprovalHookActions(
                    retry = { asked += "retry" },
                    save = { asked += "save" },
                    rotate = { asked += "rotate" },
                    disable = { asked += "disable" },
                    forgetCredential = { asked += "saved" },
                ),
            )
        }
    }

    private fun tap(text: String) = compose.onNodeWithText(text).performScrollTo().performClick()

    private fun confirm(text: String) = compose.onNodeWithText(text).performClick()

    private fun assertAsked(vararg expected: String) = compose.runOnIdle { assertEquals(expected.toList(), asked) }

    @Test
    fun turningItOnNeedsTheOwnersWord() {
        show(ApprovalHookUiState(loading = false).showing(ApprovalHookSettings(enabled = false)))

        compose.onNodeWithText("Turn on").performScrollTo().assertIsNotEnabled()
    }

    @Test
    fun aCompleteFormTurnsItOn() {
        val form = ApprovalHookForm(url = address, signed = false, trusted = true)
        show(ApprovalHookUiState(loading = false).showing(ApprovalHookSettings(enabled = false)).copy(form = form))

        tap("Turn on")
        assertAsked("save")
    }

    @Test
    fun replacingThePasswordSaysTheOldOneStops() {
        show(ApprovalHookUiState(loading = false).showing(saved))

        compose.onNodeWithText(address).assertIsDisplayed()
        tap("Replace the password…")
        compose.onNodeWithText("stops working at once", substring = true).assertIsDisplayed()
        assertAsked()
        confirm("Replace")
        assertAsked("rotate")
    }

    @Test
    fun turningItOffSaysWhatStays() {
        show(ApprovalHookUiState(loading = false).showing(saved))

        tap("Turn off…")
        compose.onNodeWithText("past decisions stand", substring = true).assertIsDisplayed()
        confirm("Cancel")
        assertAsked()
    }

    @Test
    fun savingOverAHookThatIsOnIsConfirmed() {
        val form = ApprovalHookForm(url = address, signed = false, trusted = true)
        show(ApprovalHookUiState(loading = false).showing(saved).copy(editing = true, form = form))

        tap("Save")
        assertAsked()
        confirm("Replace")
        assertAsked("save")
    }

    @Test
    fun thePasswordStaysUntilItIsSaved() {
        show(ApprovalHookUiState(loading = false).showing(saved).copy(credential = "example-credential"))

        compose.onNodeWithText("example-credential").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Turn off…").assertDoesNotExist()
        tap("I have saved it")
        assertAsked("saved")
    }

    /** What went wrong is said under the button that was pressed, once. */
    @Test
    fun aHookThatCouldNotBeSavedSaysWhyUnderTheButton() {
        val form = ApprovalHookForm(url = address, signed = false, trusted = true)
        val refused = PolicyNotice(PolicyMessage.Gateway("The service did not answer."), failed = true)
        show(ApprovalHookUiState(loading = false).showing(saved).copy(editing = true, form = form, notice = refused))

        val button = compose.onNodeWithText("Save").performScrollTo().fetchSemanticsNode().boundsInRoot
        val problem = compose.onNodeWithText("The service did not answer.").fetchSemanticsNode().boundsInRoot
        assertTrue(problem.top >= button.top)
    }

    @Test
    fun thePublicKeyIsOneTapAway() {
        show(ApprovalHookUiState(loading = false).showing(saved.copy(publicKey = "EXAMPLE KEY")))

        compose.onNodeWithText("EXAMPLE KEY").assertDoesNotExist()
        tap("Signed decisions")
        compose.onNodeWithText("EXAMPLE KEY").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun aGatewayWithoutHooksSaysWhatToDo() {
        show(ApprovalHookUiState(loading = false, unsupported = true))

        compose.onNodeWithText("Your gateway does not have approval hooks.", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Turn on").assertDoesNotExist()
    }

    @Test
    fun aConnectionWithoutHttpsIsExplained() {
        val refused = GatewayException.ServerError(400, "HTTPS required", "HTTPS_REQUIRED")
        show(ApprovalHookUiState(loading = false, error = refused))

        compose.onNodeWithText("Approval hooks need an HTTPS connection.", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Retry").assertDoesNotExist()
    }
}
