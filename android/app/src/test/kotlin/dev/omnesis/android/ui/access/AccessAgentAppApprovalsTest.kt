// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.*
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

/**
 * Where an Answer rule's connections may ask for an approval inside the agent's own app. The level's page and its
 * review offer the decision; a new level's walk leaves it at its default.
 */
class AccessAgentAppApprovalsTest {
    private val source = AccessSourceInstance("mail:reader@example.org", "Mail", sourceType = "mail")
    private val overview = AccessOverview(emptyList(), listOf(source))
    private val default = AccessAgentAppApprovals()
    private val link = AccessAgentAppApprovals(cards = true, terminal = true, show = AccessAgentAppShow.LINK)
    private val off = AccessAgentAppApprovals(cards = false, terminal = false)
    private fun answer(approvals: AccessAgentAppApprovals? = null) =
        AccessGrantRule.answer(AccessSourceBoundary(AccessSourceMode.ALLOWLIST, listOf(source.id)), AccessAnswerRelease.unreviewed()).copy(agentAppApprovals = approvals)

    /** A saved level holding [rules], opened in the editor, and the overview that lists it. */
    private fun opened(vararg rules: AccessGrantRule): Pair<AccessLevelDraft, AccessOverview> {
        val level = AccessLevelSummary("level-example", "Project helper", 3, rules.toList(), 0)
        val state = overview.copy(levels = listOf(level))
        return AccessLevelDraft.opening(level, state) to state
    }

    private fun sent(draft: AccessLevelDraft): JsonElement? {
        val rule = draft.serializedRules.single { it.capability == AccessCapability.ANSWER }
        return OmnesisJson.parseToJsonElement(OmnesisJson.encodeToString(AccessGrantRule.serializer(), rule)).jsonObject["agentAppApprovals"]
    }
    private fun json(text: String): JsonObject = OmnesisJson.parseToJsonElement(text).jsonObject

    @Test fun anEditThatDoesNotChooseSendsNothingWhenTheGatewaySentNothing() {
        val (saved, _) = opened(answer())
        assertEquals(default, saved.agentAppApprovals)
        assertNull(sent(saved.copy(name = "Updated helper")))
    }

    @Test fun aSavedValueSurvivesAnUnrelatedEdit() {
        val (saved, _) = opened(answer(link))
        assertEquals(link, saved.agentAppApprovals)
        assertEquals(json("""{"cards":true,"terminal":true,"show":"link"}"""), sent(saved.copy(name = "Updated helper")))
    }

    @Test fun aChoiceIsSentWholeTheDefaultIncluded() {
        val (saved, _) = opened(answer(off))
        assertEquals(json("""{"cards":true,"terminal":false,"show":"answer"}"""), sent(saved.withAgentAppApprovals(default)))
        assertEquals(json("""{"cards":false,"terminal":false,"show":"answer"}"""), sent(saved))
    }

    @Test fun choosingTheDefaultOnADefaultLevelIsNoChange() {
        val (saved, state) = opened(answer())
        val chosen = saved.withAgentAppApprovals(default)
        assertFalse(chosen.isChangedFrom(saved.savedLevel(state)))
        assertEquals(emptyList<AccessLevelChange>(), chosen.changes(state))
    }

    @Test fun whatIsShownIsNoChangeWhileNothingAsksInTheApp() {
        val (saved, state) = opened(answer(off))
        val chosen = saved.withAgentAppApprovals(off.copy(show = AccessAgentAppShow.LINK))
        assertFalse(chosen.isChangedFrom(saved.savedLevel(state)))
        assertEquals(emptyList<AccessLevelChange>(), chosen.changes(state))
        val (asking, askingState) = opened(answer(default))
        val linked = asking.withAgentAppApprovals(default.copy(show = AccessAgentAppShow.LINK))
        assertTrue(linked.isChangedFrom(asking.savedLevel(askingState)))
        assertEquals("Cards in chat apps, with a link", linked.changes(askingState).single().after)
    }

    @Test fun aChangeIsReviewedBeforeAndAfterAndNotAsUnchanged() {
        val (saved, state) = opened(answer())
        val changed = saved.withAgentAppApprovals(off)
        assertTrue(changed.isChangedFrom(saved.savedLevel(state)))
        val change = changed.changes(state).single()
        assertEquals(AccessLevelPage.AGENT_APP, change.page)
        assertEquals("Approve from the agent's app", change.title)
        assertEquals("Cards in chat apps", change.before)
        assertEquals("Only in Omnesis", change.after)
        assertTrue(changed.unchangedDecisions(state).none { it.page == AccessLevelPage.AGENT_APP })
    }

    @Test fun grantingOrWithdrawingAnswerIsNotAChangeOfThisDecision() {
        val (notesOnly, notesState) = opened(AccessGrantRule.notes())
        val granted = notesOnly.setRule(answer(link))
        assertTrue(granted.changes(notesState).none { it.page == AccessLevelPage.AGENT_APP })
        val (withAnswer, answerState) = opened(answer(link), AccessGrantRule.notes())
        val withdrawn = withAnswer.enabled(AccessCapability.ANSWER, false, answerState)
        assertTrue(withdrawn.changes(answerState).none { it.page == AccessLevelPage.AGENT_APP })
    }

    @Test fun theDecisionIsListedOnlyWhileAnswerIsHeld() {
        val listed = levelDecisions("Helper", listOf(answer(link)), overview)
        assertEquals(
            AccessDecision(AccessLevelPage.AGENT_APP, "Approve from the agent's app", "Cards in chat apps and questions in the terminal, with a link"),
            listed.last(),
        )
        val withoutAnswer = levelDecisions("Helper", listOf(AccessGrantRule.notes(), AccessGrantRule.direct(AccessSourceBoundary(AccessSourceMode.ALL, emptyList()))), overview)
        assertTrue(withoutAnswer.none { it.page == AccessLevelPage.AGENT_APP })
        val (saved, state) = opened(answer(link), AccessGrantRule.notes())
        assertEquals(default, saved.enabled(AccessCapability.ANSWER, false, state).agentAppApprovals)
    }

    /** A new level walks every decision but this one, which starts at its default and is changed from the review. */
    @Test fun theCreationWalkNeverAsksIt() {
        val fresh = AccessLevelDraft.opening(null, overview)
        assertFalse(AccessLevelPage.AGENT_APP in fresh.createPages())
        val watching = fresh.copy(watchesOffered = true)
        assertEquals(listOf(AccessLevelPage.RELEASE, AccessLevelPage.WATCHES, AccessLevelPage.REVIEW), watching.createPages().takeLast(3))
        assertNull(sent(fresh))
        assertEquals(default, fresh.agentAppApprovals)
    }

    @Test fun everyCombinationHasItsOneLineSummary() {
        fun summary(cards: Boolean, terminal: Boolean, show: AccessAgentAppShow) = agentAppApprovalsSummary(AccessAgentAppApprovals(cards, terminal, show))
        assertEquals(R.string.access_flow_question_agent_app, AccessLevelPage.AGENT_APP.questionRes(creating = false))
        assertEquals("Cards in chat apps", summary(true, false, AccessAgentAppShow.ANSWER))
        assertEquals("Cards in chat apps, with a link", summary(true, false, AccessAgentAppShow.LINK))
        assertEquals("Questions in the terminal", summary(false, true, AccessAgentAppShow.ANSWER))
        assertEquals("Questions in the terminal, with a link", summary(false, true, AccessAgentAppShow.LINK))
        assertEquals("Cards in chat apps and questions in the terminal", summary(true, true, AccessAgentAppShow.ANSWER))
        assertEquals("Cards in chat apps and questions in the terminal, with a link", summary(true, true, AccessAgentAppShow.LINK))
        for (show in AccessAgentAppShow.entries) assertEquals("Only in Omnesis", summary(false, false, show))
    }
}
