// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.MergeCandidate
import dev.omnesis.android.transport.dto.MergeCandidateCounts
import dev.omnesis.android.transport.dto.MergeCandidatesResponse
import dev.omnesis.android.transport.dto.MergeJudgement
import dev.omnesis.android.transport.dto.MergeRulePerson
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.ui.common.Loadable
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What a tap does on the possible duplicates and the merged people. All fixture data is invented. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "en-w411dp-h891dp-xxhdpi")
class MergePagesUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(content: @Composable () -> Unit) = compose.setContent { OmnesisTheme(darkTheme = true) { content() } }

    private val page = MergeCandidatesResponse(
        items = listOf(
            MergeCandidate(
                id = "c1", clusterId = "maya",
                resolvedSideA = listOf(MergeRulePerson("p1", "Maya Reeves", aliases = listOf(MergeRuleSide("email", "maya.reeves@example.com")))),
                resolvedSideB = listOf(MergeRulePerson("p2", "Maya (mobile)", aliases = listOf(MergeRuleSide("phone", "+1 (555) 010-0143")))),
                judgement = MergeJudgement("d1", lane = "merge", score = 3.1, threshold = 3.0, enforced = false),
            ),
        ),
        counts = MergeCandidateCounts(pending = 1),
    )

    @Composable
    private fun Duplicates(onMerge: suspend (List<String>) -> Unit = {}, onDismiss: suspend (List<String>) -> Unit = {}) =
        MergeCandidatesContent(Loadable.Content(page), onBack = {}, onRetry = {}, onMerge = onMerge, onDismiss = onDismiss)

    @Test fun `dismissing a suggestion asks first and says so where the suggestion stood`() {
        val dismissed = mutableListOf<List<String>>()
        show { Duplicates(onDismiss = { dismissed += it }) }
        compose.onNodeWithTag("merge-candidate-dismiss").performScrollTo().performClick()
        compose.onNodeWithText("Omnesis won’t suggest merging them again.").assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(emptyList<List<String>>(), dismissed)
        compose.onNodeWithTag("merge-candidate-dismiss").performScrollTo().performClick()
        compose.onNodeWithText("Dismiss suggestion").performClick()
        compose.waitForIdle()
        assertEquals(listOf(listOf("c1")), dismissed)
        compose.onNodeWithText("Dismissed. Omnesis won’t suggest this again.").assertIsDisplayed()
        compose.onNodeWithTag("merge-candidate-merge").assertDoesNotExist()
    }

    @Test fun `a refused merge says why on the suggestion and leaves it there`() {
        show { Duplicates(onMerge = { throw GatewayException.NotFound() }) }
        compose.onNodeWithTag("merge-candidate-merge").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("This suggestion is no longer there. Pull down to refresh.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("merge-candidate-merge").assertExists()
    }

    @Test fun `tapping anywhere on a person unticks them and one person cannot be merged`() {
        show { Duplicates() }
        compose.onNodeWithText("Merge 2 people").assertExists()
        compose.onNodeWithText("+1 (555) 010-0143").performClick()
        compose.onNodeWithText("1 of 2 selected").assertExists()
        compose.onNodeWithTag("merge-candidate-merge").assertIsNotEnabled()
    }

    @Test fun `the score is behind the technical details`() {
        show { Duplicates() }
        compose.onNodeWithText("Omnesis thinks this is the same person.").assertExists()
        compose.onNodeWithText("Score", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Technical details").performScrollTo().performClick()
        compose.onNodeWithText("Score", substring = true).assertExists()
    }

    private fun judged(lane: String) = page.copy(
        items = page.items.map { it.copy(judgement = MergeJudgement("d1", lane = lane, score = 2.0, threshold = 3.0)) },
    )

    @Test fun `nobody starts ticked when Omnesis is not sure`() {
        show { MergeCandidatesContent(Loadable.Content(judged("unsure")), onBack = {}, onRetry = {}) }
        compose.onNodeWithText("Omnesis isn’t sure and leaves this to you.").assertExists()
        compose.onNodeWithText("0 of 2 selected").assertExists()
        compose.onNodeWithTag("merge-candidate-merge").assertIsNotEnabled()
        compose.onNodeWithText("+1 (555) 010-0143").performClick()
        compose.onNodeWithText("maya.reeves@example.com").performClick()
        compose.onNodeWithText("Merge 2 people").assertExists()
    }

    @Test fun `a choice outlives a reload that failed and one that changed the opinion`() {
        var state by mutableStateOf<Loadable<MergeCandidatesResponse>>(Loadable.Content(page))
        show { MergeCandidatesContent(state, onBack = {}, onRetry = {}) }
        compose.onNodeWithText("+1 (555) 010-0143").performClick()
        compose.onNodeWithText("maya.reeves@example.com").performClick()
        compose.onNodeWithText("maya.reeves@example.com").performClick()
        compose.onNodeWithText("1 of 2 selected").assertExists()
        state = Loadable.Error(GatewayException.NotFound())
        compose.waitForIdle()
        state = Loadable.Content(judged("unsure"))
        compose.waitForIdle()
        compose.onNodeWithText("1 of 2 selected").assertExists()
        state = Loadable.Content(page)
        compose.waitForIdle()
        compose.onNodeWithText("1 of 2 selected").assertExists()
    }

    private val maya = MergeIdentity(
        id = "maya", person = MergeRulePerson("p1", "Maya Reeves"), name = "Maya Reeves", canonicalEmail = "maya.reeves@example.com",
        latest = null, kinds = setOf("user"),
        sources = listOf(
            MergeIdentity.Source(
                ruleId = "r1", groupId = null, alias = "+1 (555) 010-0143", aliasType = "phone", name = "Maya (mobile)",
                personId = "p2", sourceIds = emptyList(), reason = "Shared phone number",
            ),
        ),
    )

    @Test fun `a merged person opens on their own page and undoing asks first`() {
        val undone = mutableListOf<String>()
        var people by mutableStateOf(listOf(maya))
        show {
            MergeRulesContent(
                Loadable.Content(people), {}, {},
                actions = MergeRulesActions(onUndo = { merges -> undone += merges.map { it.id } }),
            )
        }
        compose.onNodeWithText("Shared phone number").assertDoesNotExist()
        compose.onNodeWithText("Maya Reeves").performClick()
        compose.onNodeWithText("Shared phone number").assertIsDisplayed()
        compose.onNodeWithTag("merge-undo-this").performScrollTo().performClick()
        assertEquals(emptyList<String>(), undone)
        compose.onNodeWithText("Undo").performClick()
        assertEquals(listOf("maya"), undone)
        people = emptyList()
        compose.waitForIdle()
        compose.onNodeWithText("Nobody is merged").assertIsDisplayed()
    }

    @Test fun `a merge Omnesis made says so and folds the scores it went by`() {
        val judged = maya.sources.single().copy(
            reason = "example-judge scored it 3.8", judgement = MergeJudgement("d2", lane = "merge", score = 3.8, threshold = 3.0, enforced = true),
        )
        show { MergeRulesContent(Loadable.Content(listOf(maya.copy(sources = listOf(judged)))), onBack = {}, onRetry = {}) }
        compose.onNodeWithText("Maya Reeves").performClick()
        compose.onNodeWithText("Omnesis merged them. You can undo it.").assertExists()
        compose.onNodeWithText("3.8", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Technical details").performScrollTo().performClick()
        compose.onNodeWithText("3.80", substring = true).assertExists()
    }

    @Test fun `the back arrow leaves the merged person before the list`() {
        var left = 0
        show { MergeRulesContent(Loadable.Content(listOf(maya)), onBack = { left++ }, onRetry = {}) }
        compose.onNodeWithText("Maya Reeves").performClick()
        compose.onNodeWithContentDescription("Back").performClick()
        assertEquals(0, left)
        compose.onNodeWithText("Maya Reeves").assertExists()
        compose.onNodeWithContentDescription("Back").performClick()
        assertEquals(1, left)
    }
}
