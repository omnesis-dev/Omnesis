// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test

/**
 * How an Answer rule's connections may ask for an approval inside the agent's own client. The level's page and its
 * review offer the decision; a new level's walk leaves it at its default.
 */
class AccessMcpElicitationTest {
    private val source = AccessSourceInstance("mail:reader@example.org", "Mail", sourceType = "mail")
    private val overview = AccessOverview(emptyList(), listOf(source))
    private fun answer(mode: AccessMcpElicitation? = null) =
        AccessGrantRule.answer(AccessSourceBoundary(AccessSourceMode.ALLOWLIST, listOf(source.id)), AccessAnswerRelease.unreviewed()).copy(mcpElicitation = mode)

    /** A saved level holding [rules], opened in the editor, and the overview that lists it. */
    private fun opened(vararg rules: AccessGrantRule): Pair<AccessLevelDraft, AccessOverview> {
        val level = AccessLevelSummary("level-example", "Project helper", 3, rules.toList(), 0)
        val state = overview.copy(levels = listOf(level))
        return AccessLevelDraft.opening(level, state) to state
    }

    private fun sentAnswer(draft: AccessLevelDraft): JsonObject {
        val rule = draft.serializedRules.single { it.capability == AccessCapability.ANSWER }
        return OmnesisJson.parseToJsonElement(OmnesisJson.encodeToString(AccessGrantRule.serializer(), rule)).jsonObject
    }

    @Test fun anEditThatDoesNotChooseSendsNothingForADefaultLevel() {
        val (saved, _) = opened(answer())
        assertEquals(AccessMcpElicitation.FORM, saved.mcpElicitation)
        val renamed = saved.copy(name = "Updated helper")
        assertNull(sentAnswer(renamed)["mcpElicitation"])
    }

    @Test fun aSavedNonDefaultValueSurvivesAnUnrelatedEdit() {
        val (saved, _) = opened(answer(AccessMcpElicitation.LINK))
        assertEquals(AccessMcpElicitation.LINK, saved.mcpElicitation)
        assertEquals("link", sentAnswer(saved.copy(name = "Updated helper"))["mcpElicitation"]?.jsonPrimitive?.content)
    }

    @Test fun aChoiceIsSentExplicitlyFormIncluded() {
        val (saved, _) = opened(answer(AccessMcpElicitation.DISABLED))
        assertEquals("form", sentAnswer(saved.withMcpElicitation(AccessMcpElicitation.FORM))["mcpElicitation"]?.jsonPrimitive?.content)
        assertEquals("link", sentAnswer(saved.withMcpElicitation(AccessMcpElicitation.LINK))["mcpElicitation"]?.jsonPrimitive?.content)
    }

    @Test fun choosingTheDefaultOnADefaultLevelIsNoChange() {
        val (saved, state) = opened(answer())
        val chosen = saved.withMcpElicitation(AccessMcpElicitation.FORM)
        assertFalse(chosen.isChangedFrom(saved.savedLevel(state)))
        assertEquals(emptyList<AccessLevelChange>(), chosen.changes(state))
    }

    @Test fun aChangedModeIsReviewedBeforeAndAfterAndNotAsUnchanged() {
        val (saved, state) = opened(answer())
        val changed = saved.withMcpElicitation(AccessMcpElicitation.DISABLED)
        assertTrue(changed.isChangedFrom(saved.savedLevel(state)))
        val change = changed.changes(state).single()
        assertEquals(AccessLevelPage.ELICITATION, change.page)
        assertEquals("MCP elicitation", change.title)
        assertEquals("Approve in the agent's app", change.before)
        assertEquals("Approve in Omnesis only", change.after)
        assertTrue(changed.unchangedDecisions(state).none { it.page == AccessLevelPage.ELICITATION })
    }

    @Test fun grantingOrWithdrawingAnswerIsNotAnElicitationChange() {
        val (notesOnly, notesState) = opened(AccessGrantRule.notes())
        val granted = notesOnly.setRule(answer(AccessMcpElicitation.LINK))
        assertTrue(granted.changes(notesState).none { it.page == AccessLevelPage.ELICITATION })
        val (withAnswer, answerState) = opened(answer(AccessMcpElicitation.LINK), AccessGrantRule.notes())
        val withdrawn = withAnswer.enabled(AccessCapability.ANSWER, false, answerState)
        assertTrue(withdrawn.changes(answerState).none { it.page == AccessLevelPage.ELICITATION })
    }

    @Test fun theDecisionIsListedOnlyWhileAnswerIsHeld() {
        val listed = levelDecisions("Helper", listOf(answer(AccessMcpElicitation.LINK)), overview)
        assertEquals(
            AccessDecision(AccessLevelPage.ELICITATION, "MCP elicitation", "Approve on an Omnesis page the agent links to"),
            listed.last(),
        )
        val withoutAnswer = levelDecisions("Helper", listOf(AccessGrantRule.notes(), AccessGrantRule.direct(AccessSourceBoundary(AccessSourceMode.ALL, emptyList()))), overview)
        assertTrue(withoutAnswer.none { it.page == AccessLevelPage.ELICITATION })
        val (saved, state) = opened(answer(AccessMcpElicitation.LINK), AccessGrantRule.notes())
        assertEquals(AccessMcpElicitation.FORM, saved.enabled(AccessCapability.ANSWER, false, state).mcpElicitation)
    }

    /** A new level walks every decision but this one, which starts at its default and is changed from the review. */
    @Test fun theCreationWalkNeverAsksIt() {
        val fresh = AccessLevelDraft.opening(null, overview)
        assertFalse(AccessLevelPage.ELICITATION in fresh.createPages())
        val watching = fresh.copy(watchesOffered = true)
        assertEquals(listOf(AccessLevelPage.RELEASE, AccessLevelPage.WATCHES, AccessLevelPage.REVIEW), watching.createPages().takeLast(3))
        assertNull(sentAnswer(fresh)["mcpElicitation"])
        assertEquals(AccessMcpElicitation.FORM, fresh.mcpElicitation)
    }

    @Test fun theChoiceOffersThePortalsThreeModesInOrder() {
        assertEquals(listOf(AccessMcpElicitation.FORM, AccessMcpElicitation.LINK, AccessMcpElicitation.DISABLED), MCP_ELICITATION_OPTIONS.map { it.value })
        assertEquals(R.string.access_flow_question_elicitation, AccessLevelPage.ELICITATION.questionRes(creating = false))
        assertEquals("Approve in the agent's app", mcpElicitationSummary(AccessMcpElicitation.FORM))
        assertEquals("Approve on an Omnesis page the agent links to", mcpElicitationSummary(AccessMcpElicitation.LINK))
        assertEquals("Approve in Omnesis only", mcpElicitationSummary(AccessMcpElicitation.DISABLED))
    }
}
