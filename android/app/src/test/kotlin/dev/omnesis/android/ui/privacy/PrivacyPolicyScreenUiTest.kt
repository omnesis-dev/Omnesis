// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplate
import dev.omnesis.android.transport.dto.PrivacyPolicyVersion
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PrivacyPolicyScreenUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val asked = mutableListOf<String>()
    private var state by mutableStateOf(
        PrivacyPolicyUiState(
            loading = false,
            familyId = "family-everyday",
            familyName = "Everyday policy",
            policy = PrivacyPolicyDocument(
                policy = "# Sharing\n\nOnly approved summaries may leave Omnesis.",
                revision = "r1",
            ),
            editability = PrivacyPolicyEditability.ALLOWED,
        ),
    )

    private val actions = PrivacyPolicyActions(
        back = { asked += "back" },
        retry = { asked += "retry" },
        edit = { asked += "edit" },
        write = { asked += "write $it" },
        discard = { asked += "discard" },
        review = { asked += "review" },
        retryAccess = { asked += "access" },
        save = { asked += "save" },
        openHistory = { asked += "history" },
        openVersion = { asked += "version $it" },
        restore = { asked += "restore" },
        rename = { asked += "rename $it" },
        duplicate = { asked += "duplicate $it" },
        askToDelete = { asked += "ask to delete" },
        delete = { asked += "delete" },
    )

    private fun show(change: PrivacyPolicyUiState.() -> PrivacyPolicyUiState = { this }) {
        state = state.change()
        compose.setContent { OmnesisTheme(darkTheme = false) { PrivacyPolicyContent(state, actions) } }
    }

    private fun assertAsked(vararg expected: String) = compose.runOnIdle { assertEquals(expected.toList(), asked) }

    private fun tap(text: String) = compose.onNodeWithText(text).performClick()

    private fun menu(entry: String) {
        compose.onNodeWithContentDescription("More actions").performClick()
        tap(entry)
    }

    /* ── Reading ── */

    @Test
    fun thePolicyIsShownUnderItsNameWithItsActions() {
        show()

        compose.onNodeWithText("Everyday policy").assertIsDisplayed()
        compose.onNodeWithText("Only approved summaries may leave Omnesis.").performScrollTo().assertIsDisplayed()
        tap("Edit")
        menu("Version history")
        assertAsked("edit", "history")
    }

    /** It is reached from the Policies list and from a reviewed exchange, so its leading action pops. */
    @Test
    fun theLeadingActionGoesBack() {
        show()

        compose.onNodeWithContentDescription("Back").assertIsDisplayed().performClick()
        assertAsked("back")
    }

    /** A link that names only the family id still opens; the title then says what the screen is. */
    @Test
    fun aRouteWithoutANameFallsBackToAGenericTitle() {
        show { copy(familyName = null) }

        compose.onAllNodesWithText("Privacy policy")[0].assertIsDisplayed()
    }

    @Test
    fun anUnreachableGatewayOffersARetryRatherThanAnEmptyDocument() {
        show { copy(policy = null, error = IllegalStateException("offline")) }

        compose.onNodeWithText("Edit").assertDoesNotExist()
        compose.onNodeWithContentDescription("More actions").assertDoesNotExist()
        tap("Retry")
        assertAsked("retry")
    }

    /** Reading and the history still work; nothing that the gateway would refuse is offered. */
    @Test
    fun aGatewayThatTakesNoChangesFromPhonesOffersOnlyReading() {
        show { copy(editability = PrivacyPolicyEditability.NEEDS_UPDATE) }

        compose.onNodeWithText("Update Omnesis on your gateway to change policies from this app.").assertIsDisplayed()
        compose.onNodeWithText("Edit").assertDoesNotExist()
        compose.onNodeWithContentDescription("More actions").performClick()
        compose.onNodeWithText("Version history").assertIsDisplayed()
        compose.onNodeWithText("Rename").assertDoesNotExist()
        compose.onNodeWithText("Duplicate").assertDoesNotExist()
        compose.onNodeWithText("Delete").assertDoesNotExist()
    }

    @Test
    fun unsavedChangesAreOfferedBack() {
        show { copy(draft = PrivacyPolicyDraft("mine", "r1")) }

        tap("Continue editing")
        assertAsked("edit")
    }

    /* ── Deleting ── */

    @Test
    fun deletingIsConfirmedFirst() {
        show()
        menu("Delete")
        assertAsked("ask to delete")

        state = state.copy(deletion = PolicyDeletionPrompt.Confirm)
        compose.onNodeWithText("Delete Everyday policy?").assertIsDisplayed()
        tap("Delete policy")
        assertAsked("ask to delete", "delete")
    }

    @Test
    fun aPolicyInUseSaysWhyItStays() {
        show {
            copy(deletion = PolicyDeletionPrompt.Blocked(PolicyMessage.Gateway("Used by the Assistant access level.")))
        }

        compose.onNodeWithText("Used by the Assistant access level.").assertIsDisplayed()
        compose.onNodeWithText("Delete policy").assertDoesNotExist()
    }

    /* ── Editing and reviewing ── */

    @Test
    fun whatIsTypedBecomesTheDraft() {
        show { copy(page = PrivacyPolicyPage.EDIT) }
        compose.onNodeWithText("Review").assertIsNotEnabled()

        compose.onNodeWithTag("policy.editor").performTextReplacement("new text")
        assertAsked("write new text")
    }

    @Test
    fun discardingADraftIsConfirmedFirst() {
        show { copy(page = PrivacyPolicyPage.EDIT, draft = PrivacyPolicyDraft("mine", "r1")) }

        tap("Discard changes")
        compose.onNodeWithText("Discard your changes?").assertIsDisplayed()
        tap("Keep editing")
        assertAsked()
    }

    @Test
    fun aDraftOverChangedTextSaysSoAndCanStillBeReviewed() {
        show { copy(page = PrivacyPolicyPage.EDIT, draft = PrivacyPolicyDraft("mine", "r0")) }

        compose.onNodeWithText("Your draft is kept", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Review").assertIsEnabled().performClick()
        assertAsked("review")
    }

    /** The owner sees who a change reaches before the button that makes it works. */
    @Test
    fun savingWaitsForTheAccessItReaches() {
        show { copy(page = PrivacyPolicyPage.REVIEW, draft = PrivacyPolicyDraft("mine", "r1")) }
        compose.onNodeWithText("Save").assertIsNotEnabled()
        tap("Try again")

        state = state.copy(overview = AccessOverview(emptyList(), emptyList()))
        compose.onNodeWithText("No access levels or connections currently use this policy.").assertIsDisplayed()
        tap("Save")
        assertAsked("access", "save")
    }

    /** What changes is named rule by rule; every changed line is one tap away, and back returns to the review. */
    @Test
    fun aReviewNamesTheChangedRulesAndOpensEveryLine() {
        val table = "| Topic | Summary |\n| --- | --- |\n| Files | Allow |\n| Money | Deny |"
        show {
            copy(
                page = PrivacyPolicyPage.REVIEW,
                policy = policy?.copy(policy = table),
                draft = PrivacyPolicyDraft("| Topic | Summary |\n| --- | --- |\n| Files | Deny |", "r1"),
                overview = AccessOverview(emptyList(), emptyList()),
            )
        }

        compose.onNodeWithText("Summary: Allow → Deny").assertIsDisplayed()
        compose.onNodeWithText("Money").assertIsDisplayed()
        compose.onNodeWithContentDescription("Removed").assertExists()
        tap("Line by line")
        compose.onNodeWithContentDescription("| Money | Deny |", substring = true).assertExists()
        compose.onNodeWithText("Save").assertDoesNotExist()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("Save").assertIsEnabled()
        assertAsked()
    }

    /* ── Versions ── */

    @Test
    fun theHistoryMarksTheCurrentVersionAndOpensOlderOnes() {
        show {
            copy(
                page = PrivacyPolicyPage.HISTORY,
                versions = listOf(
                    PrivacyPolicyVersion(2, "r1", action = "edit"),
                    PrivacyPolicyVersion(1, "r0", action = "bootstrap"),
                ),
            )
        }

        compose.onNodeWithText("Current").assertIsDisplayed()
        tap("Version 1")
        assertAsked("version 1")
    }

    @Test
    fun restoringAVersionIsConfirmedAndSaysADraftIsLost() {
        show {
            copy(
                page = PrivacyPolicyPage.VERSION,
                opened = OpenedPolicyVersion(1, "older text"),
                draft = PrivacyPolicyDraft("mine", "r1"),
            )
        }

        tap("Restore")
        compose.onNodeWithText("discard your unsaved draft", substring = true).assertIsDisplayed()
        tap("Restore as new version")
        assertAsked("restore")
    }

    /* ── Creating ── */

    @Test
    fun aNewPolicyNeedsANameAndATemplate() {
        val templates = listOf(
            PrivacyPolicyTemplate("careful", "Careful", "Shares summaries only.", isDefault = true),
            PrivacyPolicyTemplate("open", "Open"),
        )
        var form by mutableStateOf(PrivacyPolicyCreateUiState(templates = templates, templateId = "careful"))
        compose.setContent {
            OmnesisTheme(darkTheme = false) {
                PrivacyPolicyCreateContent(
                    state = form,
                    onClose = {},
                    onName = { form = form.copy(name = it) },
                    onChoose = { form = form.copy(templateId = it) },
                    onCreate = { asked += "create ${form.name} from ${form.templateId}" },
                )
            }
        }
        compose.onNodeWithText("Create").assertIsNotEnabled()

        compose.onNodeWithTag("policy.name").performTextReplacement("Evenings")
        tap("Open")
        tap("Create")
        assertAsked("create Evenings from open")
    }
}
