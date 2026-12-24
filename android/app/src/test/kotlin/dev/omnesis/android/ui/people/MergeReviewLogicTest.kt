// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.MergeCandidate
import dev.omnesis.android.transport.dto.MergeDecisionInput
import dev.omnesis.android.transport.dto.MergeDecisionInspection
import dev.omnesis.android.transport.dto.MergeDecisionRetained
import dev.omnesis.android.transport.dto.MergeJudgement
import dev.omnesis.android.transport.dto.MergeRulePerson
import dev.omnesis.android.transport.dto.MergeRuleSide
import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MergeReviewLogicTest {
    // --- Undo -----------------------------------------------------------------

    private fun source(id: String, group: String?) = MergeIdentity.Source(
        ruleId = id, groupId = group, alias = "$id@example.com", aliasType = "email",
        name = null, personId = null, sourceIds = emptyList(), reason = null,
    )

    private fun identity(id: String, vararg sources: MergeIdentity.Source) = MergeIdentity(
        id = id, person = null, name = id, canonicalEmail = null, latest = null, kinds = emptySet(), sources = sources.toList(),
    )

    @Test
    fun undo_removes_a_cluster_merge_as_one_and_the_rest_rule_by_rule() = runTest {
        val groups = mutableListOf<String>()
        val rules = mutableListOf<String>()
        undoMerges(
            listOf(identity("a", source("r1", "g1"), source("r2", "g1"), source("r3", null)), identity("b", source("r4", null))),
            deleteGroup = { groups += it }, deleteRule = { rules += it },
        )
        assertEquals(listOf("g1"), groups)
        assertEquals(listOf("r3", "r4"), rules)
    }

    @Test
    fun undo_on_a_gateway_without_the_group_route_removes_each_rule() = runTest {
        val rules = mutableListOf<String>()
        undoMerges(
            listOf(identity("a", source("r1", "g1"), source("r2", "g1"))),
            deleteGroup = { throw GatewayException.NotFound() }, deleteRule = { rules += it },
        )
        assertEquals(listOf("r1", "r2"), rules)
    }

    @Test
    fun undo_surfaces_any_other_failure() = runTest {
        val failure = runCatching {
            undoMerges(
                listOf(identity("a", source("r1", "g1"))),
                deleteGroup = { throw GatewayException.Forbidden() }, deleteRule = { throw AssertionError("must not fall back") },
            )
        }.exceptionOrNull()
        assertTrue(failure is GatewayException.Forbidden)
    }

    // --- Opinions ---------------------------------------------------------------

    private fun candidate(
        verdict: String? = null,
        reason: String? = null,
        at: String? = null,
        needsOperator: Boolean? = null,
        judgement: MergeJudgement? = null,
    ) = MergeCandidate(
        id = "c1",
        resolvedSideA = listOf(MergeRulePerson("p1", "Maya Reeves")),
        resolvedSideB = listOf(MergeRulePerson("p2", "", aliases = listOf(MergeRuleSide("email", "m.reeves@example.org")))),
        adjudicationVerdict = verdict, adjudicationReason = reason, adjudicatedAt = at,
        needsOperator = needsOperator, judgement = judgement,
    )

    @Test
    fun a_pair_nobody_looked_at_has_no_opinion() = assertNull(mergeOpinion(candidate()))

    @Test
    fun the_assistants_note_names_both_people() {
        val opinion = mergeOpinion(candidate("unsure", "Same name, different companies", needsOperator = true))!!
        assertEquals("Maya Reeves" to "m.reeves@example.org", opinion.names)
        assertEquals("unsure", opinion.verdict)
        assertTrue(opinion.needsOperator)
    }

    @Test
    fun an_acting_judges_own_stamp_is_not_shown_twice() {
        val judgedAt = Instant.parse("2026-03-04T10:00:00Z")
        val judgement = MergeJudgement("d1", lane = "merge", enforced = true, createdAt = judgedAt.toEpochMilli())
        val stamped = mergeOpinion(candidate("same", "Judge", at = judgedAt.toString(), judgement = judgement))!!
        assertNull(stamped.verdict)
        assertEquals(judgement, stamped.judgement)
        val later = mergeOpinion(candidate("same", "Shared phone", at = judgedAt.plusSeconds(60).toString(), judgement = judgement))!!
        assertEquals("Shared phone", later.reason)
        val shadow = mergeOpinion(candidate("same", "Shared phone", at = judgedAt.toString(), judgement = judgement.copy(enforced = false)))!!
        assertEquals("Shared phone", shadow.reason)
    }

    @Test
    fun an_opinion_reads_as_one_sentence() {
        assertEquals(R.string.merge_opinion_same, mergeOpinion(candidate("merge", "Shared phone"))!!.sentence())
        assertEquals(R.string.merge_opinion_different, mergeOpinion(candidate("distinct", "Two companies"))!!.sentence())
        assertEquals(R.string.merge_opinion_yours, mergeOpinion(candidate("unsure", "Same name", needsOperator = true))!!.sentence())
        assertEquals(R.string.merge_opinion_unsure, mergeOpinion(candidate("unsure", "Same name"))!!.sentence())
        val judged = MergeJudgement("d1", lane = "distinct", enforced = false)
        assertEquals("the automatic check stands in for a missing note", R.string.merge_opinion_different, mergeOpinion(candidate(judgement = judged))!!.sentence())
    }

    @Test
    fun a_person_is_told_apart_by_addresses_before_names_and_never_by_an_internal_identifier() {
        val lid = MergeRuleSide("lid", "88120104412233")
        val person = MergeRulePerson(
            "p", "Maya",
            aliases = listOf(MergeRuleSide("name", "Maya R."), lid, MergeRuleSide("phone", "+1 (555) 010-0143"), MergeRuleSide("email", "maya@example.com"), MergeRuleSide("name", "Maya")),
        )
        assertEquals(listOf("maya@example.com", "+1 (555) 010-0143", "Maya R."), mergeIdentifiers(person))
        assertEquals(emptyList<String>(), mergeIdentifiers(MergeRulePerson("q", "Maya", aliases = listOf(lid))))
        assertEquals(listOf(lid.alias), mergeIdentifiers(MergeRulePerson("r", "", aliases = listOf(lid))))
    }

    // --- Judgements ----------------------------------------------------------------

    @Test
    fun a_lane_reads_by_whether_it_was_acted_on_and_an_unknown_one_is_left_to_its_own_word() {
        fun outcome(lane: String?, enforced: Boolean? = true) = judgementOutcome(MergeJudgement("d1", lane = lane, enforced = enforced))
        assertEquals(JudgementOutcome.MERGED, outcome("merge"))
        assertEquals(JudgementOutcome.WOULD_MERGE, outcome("merge", enforced = false))
        assertEquals(JudgementOutcome.WOULD_DISMISS, outcome("distinct", enforced = false))
        assertEquals(JudgementOutcome.MERGE_HELD, outcome("merge-held"))
        assertNull(outcome("a-lane-from-the-future"))
        assertNull(outcome(null))
    }

    @Test
    fun a_decision_reads_its_request_and_answers() {
        val payload = decisionPayload(
            MergeDecisionInspection(
                input = MergeDecisionInput(
                    availability = "available",
                    request = Json.parseToJsonElement(
                        """{"state":{"left":"Maya Reeves","right":"m.reeves"},"questions":{
                           "same":{"instructions":"Are they one person?","criteria":["Different","Same"]},
                           "why":{"criteria":{"yes":"Shared phone"}}}}""",
                    ),
                    response = Json.parseToJsonElement(
                        """{"model":"judge-1","answers":{"same":{"type":"score","score":0.8,"probabilities":{"1":0.8,"0":0.2,"x":"?"}},
                           "why":{"type":"choice","choice":"yes"},"odd":5}}""",
                    ),
                    error = JsonNull,
                ),
            ),
        )!!
        assertEquals(listOf("left" to "Maya Reeves", "right" to "m.reeves"), payload.state.map { it.name to it.value })
        assertEquals("Are they one person?", payload.questions.first().instructions)
        assertEquals("judge-1", payload.answeredBy)
        assertEquals(DecisionPayload.Kind.Score(0.8), payload.answers[0].kind)
        assertEquals(listOf("Same", "Different"), payload.answers[0].probabilities.map { it.description })
        assertEquals(DecisionPayload.Kind.Choice("yes"), payload.answers[1].kind)
        assertEquals(DecisionPayload.Kind.Score(null), payload.answers[2].kind)
        assertFalse(payload.retained)
        assertNull(payload.failure)
    }

    @Test
    fun a_decision_falls_back_to_the_kept_copy_and_then_to_nothing() {
        val kept = decisionPayload(
            MergeDecisionInspection(
                input = MergeDecisionInput(availability = "expired"),
                retained = MergeDecisionRetained(
                    request = Json.parseToJsonElement("""{"state":"one block"}"""), requestFidelity = "redacted",
                ),
            ),
        )!!
        assertTrue(kept.retained)
        assertTrue(kept.redacted)
        assertEquals(DecisionPayload.Field(null, "one block"), kept.state.single())
        assertFalse(kept.hasResponse)
        assertNull(decisionPayload(MergeDecisionInspection()))
        assertNull(decisionPayload(MergeDecisionInspection(input = MergeDecisionInput(availability = "oversized", request = JsonPrimitive("x")))))
    }

    // --- Document filter --------------------------------------------------------------

    private fun doc(id: String, source: String?, vararg roles: String) = PersonDetailViewModel.DocRow(
        id = id, title = id, sourceLabel = "Mail", icon = SourceIconModel(), roles = roles.toList(),
        sourceId = source, sourceInstanceLabel = source ?: "Mail",
    )

    private val docs = listOf(
        doc("d1", "mail:work", "sender"),
        doc("d2", "mail:home", "recipient", "mentioned"),
        doc("d3", "mail:work", "mentioned"),
        doc("d4", null),
    )

    @Test
    fun documents_filter_by_source_and_by_what_the_person_was_in_them() {
        val options = personDocumentFilterOptions(docs)
        assertEquals(listOf("mail:home", "mail:work"), options.sources.map { it.id })
        assertEquals(listOf("mentioned", "recipient", "sender"), options.roles)
        assertTrue(options.isUseful)
        assertFalse(personDocumentFilterOptions(docs.take(1)).isUseful)

        fun shown(filter: PersonDocumentFilter) = filter.apply(docs).map { it.id }
        assertEquals(listOf("d1", "d2", "d3", "d4"), shown(PersonDocumentFilter()))
        assertEquals(listOf("d2", "d4"), shown(PersonDocumentFilter().toggleSource("mail:work")))
        val noMentions = PersonDocumentFilter().toggleRole("mentioned")
        assertEquals("a document stays while one of its roles is shown", listOf("d1", "d2", "d4"), shown(noMentions))
        assertEquals(docs.map { it.id }, shown(noMentions.toggleRole("mentioned")))
    }

    @Test
    fun a_tiny_score_does_not_read_as_zero() {
        assertEquals("—", scoreText(null))
        assertEquals("0", scoreText(0.0))
        assertEquals("4.0e-04", scoreText(0.0004))
    }
}
