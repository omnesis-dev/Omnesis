// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Editing a policy a part at a time, as the owner taps through it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PrivacyPolicySectionsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val guarded = PolicySectionsFixture.policy("guarded")
    private var state by mutableStateOf(PrivacyPolicyUiState(loading = false))
    private val writes = mutableListOf<String>()

    private fun show(text: String) {
        state = PrivacyPolicyUiState(
            loading = false, familyId = "family-everyday", familyName = "Everyday policy",
            policy = PrivacyPolicyDocument(policy = text, revision = "r1"),
            editability = PrivacyPolicyEditability.ALLOWED, page = PrivacyPolicyPage.EDIT,
        )
        val actions = PrivacyPolicyActions(write = {
            writes += it
            state = state.copy(draft = PrivacyPolicyDraft(it, "r1").takeIf { draft -> draft.text != text })
        })
        compose.setContent { OmnesisTheme(darkTheme = false) { PrivacyPolicyContent(state, actions) } }
    }

    private fun tag(tag: String) = compose.onNodeWithTag(tag)
    private fun open(tag: String) = tag(tag).performScrollTo().performClick()
    private fun tap(text: String) = compose.onNodeWithText(text).performClick()
    private fun back() = compose.onNodeWithContentDescription("Back").performClick()
    private fun sectionTag(title: String, text: String = guarded) =
        "policy.section.${PrivacyPolicySections(text).sections.first { it.title == title }.start}"

    private val credentials = "policy.rule.${PrivacyPolicySections.Credentials.ROW_LABEL}"
    private val approvals = "Always requires approval"

    @Test
    fun openingAndClosingEverySectionChangesNothing() {
        show(guarded)
        PrivacyPolicySections(guarded).sections.filterNot { it.isTable }.forEach { section ->
            open("policy.section.${section.start}")
            tap("Done")
        }
        PrivacyPolicySections(guarded).rows.orEmpty().forEach { row ->
            open("policy.rule.${row.label}")
            back()
        }
        compose.runOnIdle { assertEquals(emptyList<String>(), writes) }
    }

    @Test
    fun aChoiceChangesExactlyItsCell() {
        show(guarded)
        val row = PrivacyPolicySections(guarded).rows!!.first { !it.isCredentials }
        val column = PrivacyPolicySections.Column.SUMMARY
        val decision = PrivacyPolicySections.Decision.entries.first { it != row[column] }
        open("policy.rule.${row.label}")
        open("policy.summary.${decision.key}")
        tag("policy.summary.${decision.key}").assertIsSelected()
        compose.runOnIdle {
            assertEquals(listOf(guarded.replaceRange(row.cells.getValue(column), decision.words)), writes)
        }
    }

    @Test
    fun blockingCredentialsIsAskedFirstAndChangesTheRulesTogether() {
        show(guarded)
        open(credentials)
        open("policy.exact.deny")
        compose.onNodeWithText("Block passwords, codes and keys?").assertIsDisplayed()
        tap("Cancel")
        tag("policy.exact.approve").assertIsSelected()
        compose.runOnIdle { assertEquals(emptyList<String>(), writes) }

        open("policy.exact.deny")
        tap("Block them")
        tag("policy.exact.deny").assertIsSelected()
        compose.runOnIdle {
            val policy = PrivacyPolicySections(writes.single())
            assertFalse(policy.asksForCredentials)
            assertTrue(policy.credentialsAgree)
        }
    }

    @Test
    fun takingTheClauseOutOfItsSectionIsAskedFirst() {
        show(guarded)
        open(sectionTag(approvals))
        compose.onNodeWithText("Omnesis looks for the exact line", substring = true).assertIsDisplayed()
        tag("policy.section.text").performTextReplacement("## Always requires approval\n\n- Ask me.")
        tap("Done")
        compose.onNodeWithText("This section no longer has the exact line", substring = true).assertIsDisplayed()
        tap("Keep editing")
        compose.runOnIdle { assertEquals(emptyList<String>(), writes) }

        tap("Done")
        tap("Block them")
        compose.runOnIdle {
            val policy = PrivacyPolicySections(writes.single())
            assertFalse(policy.asksForCredentials)
            assertTrue(policy.credentialsAgree)
            assertTrue("- Ask me." in policy.text)
        }
    }

    @Test
    fun leavingASectionWithNewWordsAsksBeforeLosingThem() {
        show(guarded)
        open(sectionTag(approvals))
        tag("policy.section.text").performTextReplacement("New words.")
        back()
        tap("Keep editing")
        tag("policy.section.text").assertIsDisplayed()
        back()
        tap("Discard changes")
        tag("policy.section.text").assertDoesNotExist()
        compose.runOnIdle { assertEquals(emptyList<String>(), writes) }
    }

    @Test
    fun aSectionThatChangedMeanwhileIsNotWrittenOver() {
        show(guarded)
        open(sectionTag(approvals))
        tag("policy.section.text").performTextReplacement("New words.")
        state = state.copy(policy = PrivacyPolicyDocument(policy = "Another policy.", revision = "r2"))
        tap("Done")
        compose.onNodeWithText("The policy changed while this section was open.", substring = true).assertIsDisplayed()
        compose.runOnIdle { assertEquals(emptyList<String>(), writes) }
    }

    @Test
    fun aTableAndWrittenRulesThatDisagreeAreSaidAndAligned() {
        show(PolicySectionsFixture.policy("row-promises-what-is-blocked"))
        compose.onNodeWithText("say different things about passwords", substring = true).assertIsDisplayed()
        tap("Make them agree")
        compose.onNodeWithText("say different things about passwords", substring = true).assertDoesNotExist()
        compose.runOnIdle { assertTrue(PrivacyPolicySections(writes.single()).credentialsAgree) }
    }

    @Test
    fun theWholeTextIsOneTapAway() {
        show(guarded)
        compose.onNodeWithText("Edit as text").performScrollTo().performClick()
        tag("policy.editor").assertIsDisplayed()
        tap("Edit by section")
        tag("policy.editor").assertDoesNotExist()
        tag(credentials).assertExists()
    }

    @Test
    fun aPolicyThatCannotBeReadAsSectionsIsEditedAsText() {
        show(PolicySectionsFixture.policy("two-tables"))
        tag("policy.editor").assertIsDisplayed()
        compose.onNodeWithText("so it is edited as text", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Edit by section").assertDoesNotExist()
    }

    @Test
    fun aRuleThatIsGoneClosesItsPage() {
        show(guarded)
        open(credentials)
        state = state.copy(policy = PrivacyPolicyDocument(policy = PolicySectionsFixture.policy("only-a-table"), revision = "r2"))
        tag("policy.exact.deny").assertDoesNotExist()
        tag("policy.rule.Recipes").assertExists()
    }

    @Test
    fun theReviewSaysWhatChangesAboutCredentials() {
        show(guarded)
        val blocked = PrivacyPolicySections(guarded).settingCredentialApproval(false)!!
        state = state.copy(page = PrivacyPolicyPage.REVIEW, draft = PrivacyPolicyDraft(blocked, "r1"))
        compose.onNodeWithText("will be blocked, and you won’t be able to approve them", substring = true).assertIsDisplayed()
        state = state.copy(draft = PrivacyPolicyDraft("$guarded\nMore.", "r1"))
        compose.onNodeWithText("passwords, codes or keys", substring = true).assertDoesNotExist()
        assertNull(PrivacyPolicySections(PolicySectionsFixture.policy("no-table")).settingCredentialApproval(true))
    }
}
