// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.MergeCandidate
import dev.omnesis.android.transport.dto.MergeCandidateCounts
import dev.omnesis.android.transport.dto.MergeCandidatesResponse
import dev.omnesis.android.transport.dto.MergeDecisionInput
import dev.omnesis.android.transport.dto.MergeDecisionInspection
import dev.omnesis.android.transport.dto.MergeJudgement
import dev.omnesis.android.transport.dto.MergeRule
import dev.omnesis.android.transport.dto.MergeRulePerson
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.transport.dto.PeopleStats
import dev.omnesis.android.transport.dto.PersonAlias
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.SelfCandidate
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.people.JudgementRecord
import dev.omnesis.android.ui.people.DecisionRecord
import dev.omnesis.android.ui.people.MergeCandidatesContent
import dev.omnesis.android.ui.people.MergeIdentity
import dev.omnesis.android.ui.people.MergePickerState
import dev.omnesis.android.ui.people.MergeRulesContent
import dev.omnesis.android.ui.people.MergeUndoState
import dev.omnesis.android.ui.people.PeopleContent
import dev.omnesis.android.ui.people.PeopleViewModel
import dev.omnesis.android.ui.people.PersonDetailContent
import dev.omnesis.android.ui.people.PersonDetailViewModel
import dev.omnesis.android.ui.people.PersonMergePickerBody
import dev.omnesis.android.ui.people.PersonMergeState
import dev.omnesis.android.ui.people.SelfCandidateBanner
import dev.omnesis.android.ui.people.SelfCandidateState
import dev.omnesis.android.ui.people.SuggestionAnswer
import kotlinx.serialization.json.Json
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What the owner can do about the people graph: name themself, merge, undo a merge and review an opinion. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h1100dp-xxhdpi")
class PeopleActionsScreenshotTest {
    private val iconFor: (String) -> SourceIconModel = { id -> SourceIconModel(fallbackInitial = id.take(1).uppercase()) }

    private fun capture(name: String, content: @Composable () -> Unit) {
        for (dark in listOf(false, true)) {
            captureRoboImage(filePath = "src/test/roborazzi/people_${name}_${if (dark) "dark" else "light"}.png") {
                CompositionLocalProvider(LocalInspectionMode provides true) {
                    OmnesisTheme(darkTheme = dark) { content() }
                }
            }
        }
    }

    @Composable
    private fun Panel(content: @Composable () -> Unit) = Column(
        Modifier.fillMaxWidth().background(OmTheme.colors.bgPrimary).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) { content() }

    private val offer = SelfCandidate("maya.reeves@example.com")

    @Test
    fun self_banner() = capture("self_banner") {
        Panel {
            SelfCandidateBanner(SelfCandidateState(offer), {}, {})
            SelfCandidateBanner(SelfCandidateState(offer, saving = true), {}, {})
            SelfCandidateBanner(SelfCandidateState(offer, error = GatewayException.NotFound()), {}, {})
            SelfCandidateBanner(
                SelfCandidateState(offer, error = GatewayException.ServerError(409, "This setting is managed for this gateway.", "MANAGED_SETTING")),
                {}, {},
            )
            SelfCandidateBanner(SelfCandidateState(savedEmail = "maya.reeves@example.com"), {}, {})
        }
    }

    @Test
    fun list_with_self_banner() = capture("list_self_banner") {
        PeopleContent(
            state = PeopleViewModel.State(
                people = Loadable.Content(
                    listOf(
                        PersonSummary(id = "p1", canonicalName = "Jamie Lopez", aliasCount = 2, documentCount = 41),
                        PersonSummary(id = "p2", canonicalName = "David Lin", aliasCount = 1, documentCount = 12),
                    ),
                ),
                stats = PeopleStats(pendingMergeCandidates = 3, mergeRules = 9, selfDetected = false),
            ),
            onOpenMenu = {}, onQueryChange = {}, onRetry = {}, onOpenPerson = { _, _ -> }, iconFor = iconFor,
            self = SelfCandidateState(offer),
        )
    }

    private val maya = PersonDetail(
        id = "p1", canonicalName = "Maya Reeves",
        aliases = listOf(PersonAlias(id = "a1", aliasType = "email", alias = "maya.reeves@example.com")),
        inboundCount = 200, outboundCount = 212, interactionScore = 0.612, interactionScoreRecent = 0.0004,
        inboundScore = 0.4, outboundScore = 0.212, inboundScoreRecent = 0.0004, outboundScoreRecent = 0.0,
    )
    private val mobile = PersonDetail(
        id = "p2", canonicalName = "Maya (mobile)",
        aliases = listOf(PersonAlias(id = "a2", aliasType = "phone", alias = "+1 (555) 010-0143")),
    )
    private val mobileSummary = PersonSummary(id = "p2", canonicalName = "Maya (mobile)", sourceIds = listOf("messages:e"))

    @Composable
    private fun Picker(state: MergePickerState) = PersonMergePickerBody(
        person = maya, state = state, iconFor = iconFor, onQueryChange = {}, onSelect = {},
        onClearSelection = {}, onKeepTarget = {}, onReasonChange = {}, onCreate = {},
    )

    @Test
    fun merge_picker_results() = capture("merge_picker_results") {
        Picker(
            MergePickerState(
                query = "maya",
                results = listOf(
                    mobileSummary,
                    PersonSummary(id = "p3", canonicalName = "Maya Okafor-Lindqvist from the Riverside Estate rehearsal", sourceIds = listOf("gmail:a", "notes:c")),
                ),
            ),
        )
    }

    @Test
    fun merge_picker_confirm() = capture("merge_picker_confirm") {
        Picker(MergePickerState(query = "maya", selected = mobileSummary, target = mobile, reason = "Work and mobile"))
    }

    @Test
    fun merge_picker_names_only_refused() = capture("merge_picker_refused") {
        Picker(
            MergePickerState(
                query = "maya", selected = mobileSummary, keepTarget = true,
                target = mobile.copy(aliases = emptyList()),
                error = GatewayException.Forbidden(),
            ),
        )
    }

    private fun rule(id: String, kind: String, reason: String?) = MergeRule(
        id = id, kind = kind,
        sideA = MergeRuleSide("email", "maya.reeves@example.com"),
        sideB = MergeRuleSide("phone", "+1 (555) 010-0143"),
        winnerSide = "a", reason = reason,
    )
    private val rules = listOf(rule("r1", "user", "Work and mobile"), rule("r2", "system", null))

    private fun doc(id: String, title: String, source: String, vararg roles: String) = PersonDetailViewModel.DocRow(
        id, title, source, iconFor(source), roles.toList(), "Email", "12d ago", sourceId = source, sourceInstanceLabel = source,
    )
    private val docs = listOf(
        doc("d1", "Q4 budget review", "Mail (work)", "sender"),
        doc("d2", "Re: vendor evaluation", "Mail (home)", "recipient", "mentioned"),
        doc("d3", "Studio Northstar contract", "Files", "mentioned"),
    )

    @Composable
    private fun Person(person: PersonDetail, merge: PersonMergeState) = PersonDetailContent(
        state = Loadable.Content(PersonDetailViewModel.Content(person = person, docs = docs)),
        onBack = {}, onRetry = {}, onOpenDocument = {}, onLoadMore = {}, iconFor = iconFor, merge = merge,
    )

    @Test
    fun person_with_waiting_rules_and_filters() =
        capture("person_dormant_rules") { Person(maya, PersonMergeState(rules = rules)) }

    @Test
    fun person_merged_away_with_its_rules() = capture("person_causing_rules") {
        Person(mobile.copy(mergedInto = "p1", mergedIntoCanonicalName = "Maya Reeves"), PersonMergeState(rules = rules))
    }

    @Test
    fun person_gone() = capture("person_gone") {
        PersonDetailContent(
            state = Loadable.Error(GatewayException.NotFound()), presetName = "Maya Reeves",
            onBack = {}, onRetry = {}, onOpenDocument = {}, onLoadMore = {}, iconFor = iconFor,
        )
    }

    @Test
    fun person_merge_applying() = capture("person_merge_applying") {
        Person(maya, PersonMergeState(progress = PersonMergeState.Progress.APPLYING))
    }

    @Test
    fun person_merge_still_applying() = capture("person_merge_still_applying") {
        Person(maya, PersonMergeState(notice = PersonMergeState.Notice.StillApplying))
    }

    @Test
    fun person_rule_not_removed() = capture("person_rule_not_removed") {
        Person(maya, PersonMergeState(rules = rules, notice = PersonMergeState.Notice.DeleteFailed(GatewayException.Forbidden())))
    }

    private val judgement = MergeJudgement("d1", lane = "merge", score = 0.94, threshold = 0.9, enforced = true)

    private fun identity(id: String, name: String, judged: MergeJudgement? = null) = MergeIdentity(
        id = id, person = MergeRulePerson("p-$id", name), name = name, canonicalEmail = "$id@example.com",
        latest = null, kinds = setOf("user"),
        sources = listOf(
            MergeIdentity.Source(
                ruleId = "r-$id", groupId = null, alias = "+1 (555) 010-0143", aliasType = "phone", name = "$name (mobile)",
                personId = "p-$id-2", sourceIds = listOf("messages:e"), reason = "Shared phone number", judgement = judged,
            ),
        ),
    )
    private val identities = listOf(identity("maya", "Maya Reeves", judgement), identity("jamie", "Jamie Lopez"))

    @Test
    fun merge_rules_selected() = capture("merge_rules_selected") {
        MergeRulesContent(Loadable.Content(identities), {}, {}, iconFor = iconFor, initialSelection = setOf("maya"))
    }

    @Test
    fun merged_person() = capture("merged_person") {
        MergeRulesContent(Loadable.Content(identities), {}, {}, iconFor = iconFor, initiallyOpen = "maya")
    }

    @Test
    fun merged_person_undo_refused() = capture("merged_person_undo_refused") {
        MergeRulesContent(
            Loadable.Content(identities), {}, {}, iconFor = iconFor, initiallyOpen = "maya",
            undo = MergeUndoState(error = GatewayException.Forbidden()),
        )
    }

    @Test
    fun merge_rules_undo_failed() = capture("merge_rules_undo_failed") {
        MergeRulesContent(
            Loadable.Content(identities), {}, {}, iconFor = iconFor,
            undo = MergeUndoState(error = GatewayException.Forbidden()),
        )
    }

    private fun candidate(
        id: String, name: String, verdict: String?, reason: String?, judged: MergeJudgement? = null,
    ) = MergeCandidate(
        id = id, clusterId = id,
        resolvedSideA = listOf(MergeRulePerson("p-$id", name, aliases = listOf(MergeRuleSide("email", "$id@example.com")))),
        resolvedSideB = listOf(MergeRulePerson("q-$id", "$name (mobile)", aliases = listOf(MergeRuleSide("phone", "+1 (555) 010-0143")))),
        adjudicationVerdict = verdict, adjudicationReason = reason, judgement = judged,
    )

    @Test
    fun merge_candidates_answered() = capture("merge_candidates_answered") {
        MergeCandidatesContent(
            state = Loadable.Content(
                MergeCandidatesResponse(
                    items = listOf(candidate("david", "David Lin", null, null)),
                    counts = MergeCandidateCounts(pending = 1),
                ),
            ),
            onBack = {}, onRetry = {}, iconFor = iconFor,
            initialAnswers = mapOf(
                "maya" to SuggestionAnswer.Settled(0, "Merged 2 people. You can undo this in Merged people."),
                "david" to SuggestionAnswer.Refused("The gateway took too long to answer. Try again."),
            ),
        )
    }

    @Test
    @Config(fontScale = 1.6f, qualifiers = "w411dp-h2200dp-xxhdpi")
    fun merge_candidates_large_text() = capture("merge_candidates_large_text") { Opinions() }

    @Test
    @Config(qualifiers = "w411dp-h1500dp-xxhdpi")
    fun merge_candidates_with_opinions() = capture("merge_candidates_opinions") { Opinions() }

    @Composable
    private fun Opinions() {
        MergeCandidatesContent(
            state = Loadable.Content(
                MergeCandidatesResponse(
                    items = listOf(
                        candidate("maya", "Maya Reeves", "unsure", "The two share a first name and a project, but never an address."),
                        candidate("jamie", "Jamie Lopez", null, null, judged = judgement.copy(lane = "merge", enforced = false)),
                        candidate("david", "David Lin", null, null, judged = judgement.copy(lane = "unavailable", score = null)),
                        candidate("sarah", "Sarah Mendez", null, null),
                    ),
                    counts = MergeCandidateCounts(pending = 4),
                ),
            ),
            onBack = {}, onRetry = {}, iconFor = iconFor,
        )
    }

    private val decision = DecisionRecord.Loaded(
        MergeDecisionInspection(
            input = MergeDecisionInput(
                availability = "available",
                request = Json.parseToJsonElement(
                    """{"state":"Side A: Maya Reeves, maya.reeves@example.com. Side B: Maya (mobile), +1 (555) 010-0143.","questions":{
                       "individuals":{"instructions":"Is each side one human being?","criteria":[
                         "At least one side is not a person: a room, a list or a team mailbox.","Both sides are people."]},
                       "samePerson":{"instructions":"Do both sides describe the same human being?","criteria":[
                         "Different people.","Cannot tell from this evidence.","The same person: one individual under two addresses."]}}}""",
                ),
                response = Json.parseToJsonElement(
                    """{"model":"example-judge","answers":{
                       "individuals":{"type":"score","score":0.98,"probabilities":{"0":0.02,"1":0.98}},
                       "samePerson":{"type":"score","score":1.9,"confidence":0.8,"explanation":"Both were invited to the same rehearsal.",
                         "probabilities":{"0":0.02,"1":0.06,"2":0.92}}}}""",
                ),
            ),
        ),
    )

    @Composable
    private fun Decision(record: DecisionRecord) = GroupedPage {
        RowGroup {
            row { GroupedContent { JudgementRecord(judgement, record) } }
        }
    }

    @Test
    @Config(sdk = [34], qualifiers = "w411dp-h1300dp-xxhdpi")
    fun judge_decision() = capture("judge_decision") { Decision(decision) }

    @Test
    fun judge_decision_missing() = capture("judge_decision_missing") { Decision(DecisionRecord.Missing) }
}
