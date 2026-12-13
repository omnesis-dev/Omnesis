// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.AccessAnswerRelease
import dev.omnesis.android.transport.dto.AccessAuthorizationRequest
import dev.omnesis.android.transport.dto.AccessAuthorizationSelection
import dev.omnesis.android.transport.dto.AccessCapability
import dev.omnesis.android.transport.dto.AccessConnectionLevel
import dev.omnesis.android.transport.dto.AccessConnectionMatch
import dev.omnesis.android.transport.dto.AccessConnectionProposal
import dev.omnesis.android.transport.dto.AccessCredentialSummary
import dev.omnesis.android.transport.dto.AccessGrantRule
import dev.omnesis.android.transport.dto.AccessGrantSummary
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AccessPolicyFamilySummary
import dev.omnesis.android.transport.dto.AccessPrincipalSummary
import dev.omnesis.android.transport.dto.AccessReconnectPrincipal
import dev.omnesis.android.transport.dto.AccessReconnectProposal
import dev.omnesis.android.transport.dto.AccessSourceBoundary
import dev.omnesis.android.transport.dto.AccessSourceInstance
import dev.omnesis.android.transport.dto.AccessSourceMode
import dev.omnesis.android.transport.dto.AccessWatchApproval
import dev.omnesis.android.transport.dto.FilterAudience
import dev.omnesis.android.transport.dto.FilterRef
import dev.omnesis.android.transport.dto.FilterRule
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.SourceFilter
import dev.omnesis.android.transport.dto.StatusSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Connection step: which access level a new connection uses or which connection a new
 * sign-in replaces, the steps each path asks, and the decision and review each one produces.
 */
class AccessConnectionChoiceTest {

    /* ── Preselection ── */

    @Test fun without_a_match_the_step_opens_on_a_new_level_named_by_the_gateway() {
        val form = AccessAuthorizationForm.initial(request(), overview(), proposal())
        val choice = requireNotNull(form.connection)
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.path)
        assertEquals("Fictional assistant 2", choice.name)
        assertEquals("Fictional reading", form.level.name)
        assertFalse(choice.replacing)
        assertNull(choice.suggestedConnection(overview(), NOW))
        // The permissions a new level starts with are the level editor's for a new level.
        assertEquals(AccessLevelDraft.opening(null, overview()).rules, form.level.rules)
        assertEquals(AccessAnswerRelease.reviewed("policy_example"), form.level.rule(AccessCapability.ANSWER)?.release)
        assertEquals(
            listOf(
                AccessAuthorizationStep.CONNECTION,
                AccessAuthorizationStep.PERMISSIONS,
                AccessAuthorizationStep.DATA,
                AccessAuthorizationStep.REVIEW,
            ),
            authorizationSteps(form),
        )
    }

    @Test fun a_level_name_the_gateway_left_blank_starts_from_the_client_name_within_the_limit() {
        val long = "n".repeat(140)
        val form = AccessAuthorizationForm.initial(
            request().copy(clientName = "  $long "),
            overview(),
            proposal().copy(defaultName = long, defaultLevelName = " "),
            nowMillis = NOW,
        )
        assertEquals(120, form.connection?.name?.length)
        assertEquals("n".repeat(120), form.level.name)
    }

    @Test fun an_existing_level_recommendation_preselects_the_matched_level_and_offers_it_first() {
        val form = AccessAuthorizationForm.initial(
            request(),
            overview(),
            proposal(recommended = "existing-level", match = match(levelId = "level_research")),
        )
        val choice = requireNotNull(form.connection)
        assertEquals(AccessConnectionPath.EXISTING_LEVEL, choice.path)
        assertEquals("level_research", choice.levelId)
        assertEquals("level_research", choice.suggestedLevel(overview())?.id)
        // The suggested level first, then the rest by name regardless of case.
        assertEquals(
            listOf("level_research", "level_archive", "level_capture"),
            choice.orderedLevels(overview()).map { it.id },
        )
        assertEquals(
            listOf(AccessAuthorizationStep.CONNECTION, AccessAuthorizationStep.REVIEW),
            authorizationSteps(form),
        )
        assertEquals(
            AccessAuthorizationSelection.NewConnection(
                "Fictional assistant 2",
                AccessConnectionLevel.Existing("level_research", 3),
            ),
            form.selection(request(), overview()),
        )
    }

    @Test fun without_a_suggestion_the_levels_are_offered_by_name() {
        val choice = AccessConnectionChoice.initial(request(), overview(), proposal(), NOW)
        assertNull(choice.suggestedLevel(overview()))
        assertEquals(
            listOf("level_archive", "level_capture", "level_research"),
            choice.orderedLevels(overview()).map { it.id },
        )
    }

    @Test fun a_level_without_answer_cannot_serve_an_agent_that_needs_answer() {
        val bound = request().copy(requiresAnswer = true)
        val archive = overview().levels.single { it.id == "level_archive" }
        assertEquals("This agent needs Answer.", unavailableReason(archive.rules, bound))
        assertNull(unavailableReason(archive.rules, request()))

        // Recommended, but unable to serve this request: the step opens on a new level instead.
        val choice = AccessConnectionChoice.initial(
            bound,
            overview(),
            proposal(recommended = "existing-level", match = match(levelId = "level_archive")),
            NOW,
        )
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.path)

        // Chosen anyway, it cannot be approved.
        val chosen = choice.copy(levelId = "level_archive")
        val form = AccessAuthorizationForm.initial(bound, overview(), proposal()).copy(connection = chosen)
        assertFalse(chosen.canContinue(bound, overview(), form.level))
        assertNull(form.selection(bound, overview()))
    }

    @Test fun a_replace_recommendation_opens_on_the_matched_connection_and_suggests_it() {
        val form = AccessAuthorizationForm.initial(
            request(),
            overview(),
            proposal(recommended = "replace", match = match(matchedBy = "device")),
        )
        val choice = requireNotNull(form.connection)
        assertEquals(AccessConnectionPath.REPLACE, choice.path)
        assertEquals("principal_laptop", choice.connectionId)
        assertEquals("principal_laptop", choice.suggestedConnection(overview(), NOW)?.id)
        assertEquals(
            listOf(AccessAuthorizationStep.CONNECTION, AccessAuthorizationStep.REVIEW),
            authorizationSteps(form),
        )
        assertEquals(
            AccessAuthorizationSelection.ReplaceConnection("principal_laptop", 5),
            form.selection(request(), overview()),
        )
        // Going back to normal mode keeps the other answers.
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.copy(replacing = false).path)
    }

    @Test fun a_replace_recommendation_whose_connection_is_gone_opens_on_a_new_level() {
        val choice = AccessConnectionChoice.initial(
            request(),
            overview().copy(principals = emptyList()),
            proposal(recommended = "replace", match = match(matchedBy = "device")),
            NOW,
        )
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.path)
        assertNull(choice.suggestedConnection(overview().copy(principals = emptyList()), NOW))
    }

    @Test fun a_recommendation_this_build_does_not_know_opens_on_a_new_level() {
        val choice = AccessConnectionChoice.initial(
            request(),
            overview(),
            proposal(recommended = "something-later", match = match(levelId = "level_research")),
            NOW,
        )
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.path)
    }

    @Test fun a_replace_recommendation_whose_connection_lacks_answer_opens_on_a_new_level() {
        val bound = request().copy(requiresAnswer = true)
        val form = AccessAuthorizationForm.initial(
            bound,
            overview(),
            proposal(
                recommended = "replace",
                match = match(
                    levelId = "level_archive",
                    matchedBy = "device",
                    rules = archiveRules,
                    connectionId = "principal_aurora",
                    connectionName = "Aurora phone",
                ),
            ),
            nowMillis = NOW,
        )
        val choice = requireNotNull(form.connection)
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.path)
        assertFalse(choice.replacing)
        // The list still marks it, beside the reason it cannot be picked.
        assertEquals("principal_aurora", choice.suggestedConnection(overview(), NOW)?.id)
        // Picked by hand in replace mode, it still cannot serve the request.
        assertFalse(choice.copy(replacing = true, connectionId = "principal_aurora").canContinue(bound, overview(), form.level))
    }

    @Test fun a_new_level_recommendation_with_a_matched_level_still_suggests_that_level() {
        val form = AccessAuthorizationForm.initial(
            request(),
            overview(),
            proposal(recommended = "new-level", match = match(levelId = "level_research")),
            nowMillis = NOW,
        )
        val choice = requireNotNull(form.connection)
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.path)
        assertNull(choice.levelId)
        assertEquals("level_research", choice.suggestedLevel(overview())?.id)
        assertEquals("level_research", choice.orderedLevels(overview()).first().id)
    }

    @Test fun the_replace_suggestion_marks_the_matched_connection_whichever_is_picked() {
        val choice = AccessConnectionChoice.initial(
            request(),
            overview(),
            proposal(recommended = "replace", match = match(matchedBy = "device")),
            NOW,
        )
        assertEquals("principal_laptop", choice.suggestedConnection(overview(), NOW)?.id)
        assertEquals(
            "principal_laptop",
            choice.copy(connectionId = "principal_desk").suggestedConnection(overview(), NOW)?.id,
        )
        assertEquals("principal_laptop", choice.copy(connectionId = null).suggestedConnection(overview(), NOW)?.id)
        // A match the gateway did not recommend replacing is not suggested, even on its connection.
        assertNull(
            choice.copy(proposal = proposal(recommended = "existing-level", match = match()))
                .suggestedConnection(overview(), NOW),
        )
    }

    @Test fun a_new_level_starts_from_a_copy_of_the_matched_connections_permissions() {
        val rules = listOf(
            AccessGrantRule.notes(),
            AccessGrantRule.direct(AccessSourceBoundary(AccessSourceMode.DENYLIST, listOf("files:fictional"))),
        )
        val form = AccessAuthorizationForm.initial(
            request(),
            overview(),
            proposal(match = match(levelId = null, rules = rules)),
        )
        assertEquals(AccessConnectionPath.NEW_LEVEL, form.connection?.path)
        assertEquals(listOf(AccessCapability.NOTES, AccessCapability.DIRECT), form.level.rules.map { it.capability })
        val selection = form.selection(request(), overview()) as AccessAuthorizationSelection.NewConnection
        assertEquals("Fictional assistant 2", selection.name)
        assertEquals(AccessConnectionLevel.New("Fictional reading", rules), selection.level)
    }

    /* ── Names ── */

    @Test fun a_connection_needs_a_name_and_a_new_level_needs_one_too() {
        val base = AccessAuthorizationForm.initial(request(), overview(), proposal()).editing { it.reading(AccessCapability.ANSWER, "notes:fictional") }
        val choice = requireNotNull(base.connection)
        val level = base.level
        assertTrue(choice.canContinue(request(), overview(), level))

        val unnamed = choice.copy(name = "   ")
        assertEquals("Enter a name for this connection.", unnamed.nameError)
        assertFalse(unnamed.canContinue(request(), overview(), level))
        assertNull(base.copy(connection = unnamed).selection(request(), overview()))

        val unnamedLevel = level.copy(name = "")
        assertEquals("Enter a name for this access level.", unnamedLevel.nameError(overview()))
        assertFalse(choice.canContinue(request(), overview(), unnamedLevel))

        // A name longer than the gateway accepts is refused in the same words for both, and never sent.
        val long = "n".repeat(121)
        assertEquals("Use at most 120 characters.", choice.copy(name = long).nameError)
        assertEquals("Use at most 120 characters.", level.copy(name = long).nameError(overview()))
        assertNull(base.copy(connection = choice.copy(name = long)).selection(request(), overview()))
        assertNull(base.copy(level = level.copy(name = long)).selection(request(), overview()))
        assertNull(choice.copy(name = " " + "n".repeat(120) + " ").nameError)

        // An existing level asks no level name, and a replacement asks no name at all.
        assertTrue(choice.copy(levelId = "level_research").canContinue(request(), overview(), unnamedLevel))
        assertTrue(unnamed.copy(replacing = true, connectionId = "principal_laptop").canContinue(request(), overview(), level))

        // Names are sent trimmed.
        val padded = base.copy(level = level.copy(name = " Desk reading  "), connection = choice.copy(name = "  Desk agent "))
        val selection = padded.selection(request(), overview()) as AccessAuthorizationSelection.NewConnection
        assertEquals("Desk agent", selection.name)
        assertEquals("Desk reading", (selection.level as AccessConnectionLevel.New).name)
    }

    @Test fun a_new_level_named_like_a_live_level_is_refused_before_the_gateway_is_asked() {
        val base = AccessAuthorizationForm.initial(request(), overview(), proposal()).editing { it.reading(AccessCapability.ANSWER, "notes:fictional") }
        val choice = requireNotNull(base.connection)
        assertNull(base.level.nameError(overview()))

        // Trimmed and regardless of case, as the gateway compares live level names; the level editor refuses the name in the same words.
        listOf("Research", "  RESEARCH ", "Archive").forEach { taken ->
            val clash = base.level.copy(name = taken)
            assertEquals("An access level already uses this name. Choose another.", clash.nameError(overview()))
            assertFalse(choice.canContinue(request(), overview(), clash))
            assertNull(base.copy(level = clash).selection(request(), overview()))
        }

        // A name that only contains a live level's name is free, and so is one no live level has.
        assertNull(base.level.copy(name = "Research 2").nameError(overview()))
        assertNull(base.level.copy(name = "Research").nameError(overview().copy(levels = emptyList())))

        // Only a new level is named: an existing level or a replacement ignores the leftover name.
        val clash = base.level.copy(name = "research")
        assertTrue(choice.copy(levelId = "level_capture").canContinue(request(), overview(), clash))
        assertTrue(choice.copy(replacing = true, connectionId = "principal_laptop").canContinue(request(), overview(), clash))
    }

    @Test fun an_unpicked_replacement_or_a_level_that_went_away_cannot_continue() {
        val form = AccessAuthorizationForm.initial(request(), overview(), proposal(), nowMillis = NOW)
        val choice = requireNotNull(form.connection)
        assertFalse(choice.copy(replacing = true).canContinue(request(), overview(), form.level))
        assertFalse(choice.copy(levelId = "level_removed").canContinue(request(), overview(), form.level))
    }

    /* ── Lists ── */

    @Test fun live_connections_are_listed_most_recently_used_first_then_by_name() {
        assertEquals(
            listOf("principal_desk", "principal_laptop", "principal_aurora", "principal_zed"),
            liveConnections(overview(), NOW).map { it.id },
        )
        assertEquals(3_000L, liveConnections(overview(), NOW).first().lastUsedAt)
    }

    @Test fun expired_and_non_interactive_connections_are_not_offered_for_replacement() {
        val base = overview()
        val overview = base.copy(
            principals = base.principals + listOf(
                principal(
                    "principal_lapsed",
                    "Lapsed agent",
                    grant("grant_lapsed", 1, "level_research", researchRules, 8_000).copy(expiresAt = NOW),
                ),
                principal(
                    "principal_trial",
                    "Trial agent",
                    grant("grant_trial", 1, "level_research", researchRules, null).copy(expiresAt = NOW + 1),
                ),
                AccessPrincipalSummary(
                    "principal_service",
                    "Sync service",
                    "service",
                    listOf(grant("grant_service", 1, "level_research", researchRules, 9_000)),
                ),
            ),
        )
        assertEquals(
            listOf("principal_desk", "principal_laptop", "principal_aurora", "principal_trial", "principal_zed"),
            liveConnections(overview, NOW).map { it.id },
        )

        // Recommended for replacement, an expired connection opens the step on a new level.
        val choice = AccessConnectionChoice.initial(
            request(),
            overview,
            proposal(
                recommended = "replace",
                match = match(matchedBy = "device", connectionId = "principal_lapsed", connectionName = "Lapsed agent"),
            ),
            NOW,
        )
        assertEquals(AccessConnectionPath.NEW_LEVEL, choice.path)
        assertNull(choice.suggestedConnection(overview, NOW))
    }

    @Test fun last_use_is_worded_for_the_list() {
        assertEquals("Never used", lastUsedLabel(null, 10_000_000))
        assertEquals("Last used 2h ago", lastUsedLabel(10_000_000 - 2 * 3_600_000, 10_000_000))
    }

    /* ── Review ── */

    @Test fun a_new_level_is_reviewed_under_its_new_name_from_the_form() {
        val form = AccessAuthorizationForm.initial(request(), overview(), proposal())
        val review = reviewSummary(request(), overview(), form)
        assertEquals("Fictional assistant 2", review.connectionName)
        assertEquals("Fictional reading", review.accessLevel)
        assertTrue(review.newLevel)
        assertNull(review.replaces)
        assertEquals(form.level.serializedRules, review.rules)
        assertEquals(0, review.otherConnections)
    }

    @Test fun an_existing_level_is_reviewed_with_its_own_rules_and_the_connections_it_shares() {
        val form = AccessAuthorizationForm.initial(request(), overview(), proposal()).let {
            it.copy(connection = it.connection?.copy(levelId = "level_research"))
        }
        val review = reviewSummary(request(), overview(), form)
        assertEquals("Fictional assistant 2", review.connectionName)
        assertEquals("Research", review.accessLevel)
        assertNull(review.replaces)
        // The level is reviewed as it is saved, whatever this approval's own draft holds.
        assertEquals(overview().levels.single { it.id == "level_research" }.rules, review.rules)
        // A policy the level names but that is no longer published is stated, not replaced.
        assertEquals(
            "Privacy review · Saved policy unavailable",
            releaseSummary(review.rules.single { it.capability == AccessCapability.ANSWER }, overview()),
        )
        assertEquals(2, review.otherConnections)
        assertFalse(review.newLevel)
        val single = form.copy(connection = form.connection?.copy(levelId = "level_capture"))
        assertEquals(1, reviewSummary(request(), overview(), single).otherConnections)
    }

    @Test fun a_replacement_is_reviewed_as_the_connection_it_takes_over() {
        val form = AccessAuthorizationForm.initial(
            request(),
            overview(),
            proposal(recommended = "replace", match = match(matchedBy = "device")),
        )
        val review = reviewSummary(request(), overview(), form)
        assertEquals("Northstar laptop", review.connectionName)
        assertEquals("Research", review.accessLevel)
        assertEquals("Northstar laptop", review.replaces)
        assertEquals(
            listOf(AccessCapability.ANSWER, AccessCapability.DIRECT),
            ACCESS_CAPABILITIES.filter { capability -> review.rules.any { it.capability == capability } },
        )
        // The replaced connection is one of the level's two; one other shares it.
        assertEquals(1, review.otherConnections)
    }

    /* ── Watches: an option on Answer ── */

    private fun newLevelRules(form: AccessAuthorizationForm): List<AccessGrantRule> {
        val selection = form.selection(request(), overview()) as AccessAuthorizationSelection.NewConnection
        return (selection.level as AccessConnectionLevel.New).rules
    }

    private fun answerWire(rules: List<AccessGrantRule>): String =
        OmnesisJson.encodeToString(AccessGrantRule.serializer(), rules.single { it.capability == AccessCapability.ANSWER })

    private fun everySource(form: AccessAuthorizationForm) = form.copy(
        level = form.level.setBoundary(AccessSourceBoundary(AccessSourceMode.ALL, emptyList()), AccessCapability.ANSWER, authoringEnabled = true),
    )

    @Test fun a_policy_value_survives_an_edit_that_does_not_touch_watches() {
        val form = AccessAuthorizationForm.initial(request(), overview(), proposal(match = match(levelId = null, rules = watchesRules)))
        assertEquals(AccessWatchApproval.POLICY, form.level.watches)
        val answer = form.level.rule(AccessCapability.ANSWER)!!
        val edited = form.copy(
            level = form.level.enabled(AccessCapability.NOTES, true, overview()).setRule(answer.copy(release = AccessAnswerRelease.unreviewed())),
        )
        val wire = answerWire(newLevelRules(edited))
        assertTrue(wire, wire.contains("\"watches\":\"policy\""))
    }

    @Test fun choosing_policy_writes_it_and_off_removes_the_field() {
        val form = everySource(AccessAuthorizationForm.initial(request(), overview(), proposal(), offerWatches = true))
        val checked = form.copy(level = form.level.withWatches(AccessWatchApproval.POLICY))
        val onWire = answerWire(newLevelRules(checked))
        assertTrue(onWire, onWire.contains("\"watches\":\"policy\""))
        val off = answerWire(newLevelRules(checked.copy(level = checked.level.withWatches(AccessWatchApproval.OFF))))
        assertFalse(off, off.contains("watches"))
    }

    @Test fun the_choice_offers_off_policy_then_ask_and_sends_what_is_chosen() {
        assertEquals(listOf(AccessWatchApproval.OFF, AccessWatchApproval.POLICY, AccessWatchApproval.ASK), WATCH_APPROVAL_OPTIONS.map { it.value })
        assertEquals(listOf(R.string.access_flow_watch_approval_off, R.string.access_flow_watch_approval_policy, R.string.access_flow_watch_approval_ask), WATCH_APPROVAL_OPTIONS.map { it.titleRes })
        assertEquals(
            listOf(R.string.access_flow_watch_approval_off_detail, R.string.access_flow_watch_approval_policy_detail, R.string.access_flow_watch_approval_ask_detail),
            WATCH_APPROVAL_OPTIONS.map { it.detailRes },
        )
        val form = everySource(AccessAuthorizationForm.initial(request(), overview(), proposal(), offerWatches = true))
        val ask = form.copy(level = form.level.withWatches(AccessWatchApproval.ASK))
        val wire = answerWire(newLevelRules(ask))
        assertTrue(wire, wire.contains("\"watches\":\"ask\""))
    }

    @Test fun the_review_line_says_who_approves_each_watch() {
        assertEquals("No watches", watchesReviewSummary(AccessWatchApproval.OFF))
        assertEquals("Keeps watches your privacy policy allows.", watchesReviewSummary(AccessWatchApproval.POLICY))
        assertEquals("Keeps watches you approve.", watchesReviewSummary(AccessWatchApproval.ASK))
        assertEquals("Privacy review · Everyday", releaseSummary(watchesRules.single(), overview()))
    }

    @Test fun watches_follow_release_in_settings_and_sign_in_and_are_reviewed_separately() {
        val gateway = overview()
        fun settings(json: String): AccessLevelDraft {
            val status = OmnesisJson.decodeFromString(StatusSnapshot.serializer(), json)
            return AccessLevelDraft.forSettings(null, gateway, status.effectiveLabFlags, status.accessLevelEditing)
        }
        // Pre-Lab experimental gateways and gateways with Lab but no editor cannot add grants here.
        assertFalse(settings("""{"experimental":true}""").showsWatches)
        assertFalse(settings("""{"lab":{"watches":true}}""").showsWatches)
        assertFalse(settings("""{"lab":{"watches":false},"capabilities":{"accessLevelEditing":{"min":1,"max":1}}}""").showsWatches)
        val fresh = settings("""{"lab":{"watches":true},"capabilities":{"accessLevelEditing":{"min":1,"max":1}}}""")
        assertEquals(listOf(AccessLevelPage.RELEASE, AccessLevelPage.WATCHES, AccessLevelPage.REVIEW), fresh.createPages().takeLast(3))
        assertFalse(AccessLevelPage.WATCHES in AccessLevelDraft.opening(null, gateway).createPages())

        val form = AccessAuthorizationForm.initial(request(), gateway, proposal(), offerWatches = true)
        assertEquals(listOf(AccessLevelPage.RELEASE, AccessLevelPage.WATCHES), authorizationPositions(form).mapNotNull { it.dataPage }.takeLast(2))

        val saved = gateway.levels.first().copy(rules = watchesRules)
        val editing = AccessLevelDraft.opening(saved, gateway)
        val updated = editing.withWatches(AccessWatchApproval.ASK)
        assertTrue(updated.isChangedFrom(saved))
        assertEquals(AccessLevelPage.WATCHES, updated.changes(gateway).single().page)
        val disabled = editing.withWatches(AccessWatchApproval.OFF)
        assertTrue(disabled.showsWatches)
        assertEquals(AccessLevelPage.WATCHES, disabled.changes(gateway).single().page)
    }

    @Test fun editing_a_name_preserves_saved_watch_rules_when_status_lacks_the_editor_or_lab() {
        val gateway = overview()
        val saved = gateway.levels.first().copy(rules = watchesRules)
        for (payload in listOf("{}", """{"lab":{"watches":true}}""", """{"experimental":true}""")) {
            val status = OmnesisJson.decodeFromString(StatusSnapshot.serializer(), payload)
            val draft = AccessLevelDraft.forSettings(saved, gateway, status.effectiveLabFlags, status.accessLevelEditing)
            assertEquals(watchesRules, draft.copy(name = "Revised name").rules)
            assertEquals(AccessWatchApproval.POLICY, draft.watches)
        }
    }

    @Test fun the_step_is_offered_only_with_lab_watches_or_when_already_on() {
        assertFalse(AccessAuthorizationForm.initial(request(), overview(), proposal()).level.showsWatches)

        val lab = AccessAuthorizationForm.initial(request(), overview(), proposal(), offerWatches = true).level
        assertTrue(lab.showsWatches)
        assertFalse("Watches sit inside Answer", lab.enabled(AccessCapability.NOTES, true, overview()).enabled(AccessCapability.ANSWER, false, overview()).showsWatches)

        val kept = AccessAuthorizationForm.initial(request(), overview(), proposal(match = match(levelId = null, rules = watchesRules))).level
        assertTrue("Watches already on can be turned off", kept.showsWatches)
        assertTrue("Disabling a grant keeps the current page in the wizard", kept.withWatches(AccessWatchApproval.OFF).showsWatches)
    }

    @Test fun narrowing_or_filtering_answer_refuses_watches() {
        val form = AccessAuthorizationForm.initial(request(), overview(), proposal(match = match(levelId = null, rules = watchesRules)))
        assertTrue(form.level.answerReadsEverySource)
        assertNull(form.level.pageError(AccessLevelPage.RELEASE, overview()))

        val narrowed = form.copy(
            level = form.level.setBoundary(
                AccessSourceBoundary(AccessSourceMode.ALLOWLIST, listOf("notes:fictional")),
                AccessCapability.ANSWER,
                authoringEnabled = true,
            ),
        )
        assertEquals(WATCHES_NEED_ANSWER_MESSAGE, narrowed.level.pageError(AccessLevelPage.WATCHES, overview()))
        assertNull(narrowed.selection(request(), overview()))
        assertNull(narrowed.level.withWatches(AccessWatchApproval.OFF).watchesError)

        val filter = SourceFilter(
            "files:fictional",
            FilterAudience(NEW_ACCESS_LEVEL_ID, AccessCapability.ANSWER.wire),
            listOf(FilterRule(listOf(FilterRef.item("tree", "extra.folderId", "folder-example")), "hide")),
            "share",
        )
        val filtered = form.level.setPolicy(filter, "files:fictional", AccessCapability.ANSWER)
        assertFalse(filtered.answerReadsEverySource)
        assertEquals(WATCHES_NEED_ANSWER_MESSAGE, filtered.watchesError)
    }

    @Test fun rules_without_watches_never_gain_them() {
        val form = AccessAuthorizationForm.initial(request(), overview(), proposal(match = match(levelId = null)), offerWatches = true)
        assertEquals(AccessWatchApproval.OFF, form.level.watches)
        assertTrue(newLevelRules(form).all { it.watches == AccessWatchApproval.OFF })
    }

    @Test fun a_gateway_without_proposals_carries_watches_into_the_connect_selection() {
        val reconnect = AccessReconnectProposal(
            matchedBy = "client",
            principal = AccessReconnectPrincipal("principal_example", "Fictional research agent"),
            grant = grant("grant_example", 2, null, watchesRules, null),
        )
        val form = AccessAuthorizationForm.initial(request(), overview(), reconnect = reconnect)
        val selection = form.selection(request(), overview()) as AccessAuthorizationSelection.Connect
        assertEquals(watchesRules, selection.rules)
    }

    /* ── A gateway that predates connections ── */

    @Test fun a_gateway_without_proposals_keeps_the_connect_flow() {
        val reconnect = AccessReconnectProposal(
            matchedBy = "client",
            principal = AccessReconnectPrincipal("principal_example", "Fictional research agent"),
            grant = grant("grant_example", 2, null, listOf(AccessGrantRule.notes()), null),
        )
        val form = AccessAuthorizationForm.initial(request(), overview(), reconnect = reconnect)
        assertNull(form.connection)
        assertEquals(listOf(AccessGrantRule.notes()), form.level.rules)
        assertEquals(
            listOf(AccessAuthorizationStep.PERMISSIONS, AccessAuthorizationStep.REVIEW),
            authorizationSteps(form),
        )
        assertTrue(form.selection(request(), overview()) is AccessAuthorizationSelection.Connect)
        val review = reviewSummary(request(), overview(), form, legacyConnectionName = "Fictional research agent")
        assertEquals("Fictional research agent", review.connectionName)
        assertNull(review.accessLevel)
        assertEquals("Fictional assistant", reviewSummary(request(), overview(), form).connectionName)
    }

    private val watchesRules = listOf(
        AccessGrantRule.answer(
            AccessSourceBoundary(AccessSourceMode.ALL, emptyList()),
            AccessAnswerRelease.reviewed("policy_example"),
            AccessWatchApproval.POLICY,
        ),
    )

    private val researchRules = listOf(
        AccessGrantRule.answer(
            AccessSourceBoundary(AccessSourceMode.ALLOWLIST, listOf("notes:fictional")),
            AccessAnswerRelease.reviewed("policy_unpublished"),
        ),
        AccessGrantRule.direct(AccessSourceBoundary(AccessSourceMode.ALL, emptyList())),
    )

    private fun proposal(recommended: String = "new-level", match: AccessConnectionMatch? = null) =
        AccessConnectionProposal(
            defaultName = "Fictional assistant 2",
            defaultLevelName = "Fictional reading",
            match = match,
            recommended = recommended,
        )

    private fun match(
        levelId: String? = "level_research",
        matchedBy: String = "client",
        rules: List<AccessGrantRule> = researchRules,
        connectionId: String = "principal_laptop",
        connectionName: String = "Northstar laptop",
    ) = AccessConnectionMatch(
        connectionId = connectionId,
        connectionName = connectionName,
        matchedBy = matchedBy,
        levelId = levelId,
        grant = grant("grant_laptop", 5, levelId, rules, 2_000),
    )

    private fun grant(id: String, revision: Int, levelId: String?, rules: List<AccessGrantRule>, lastUsedAt: Long?) =
        AccessGrantSummary(
            id = id,
            name = "$id access",
            revision = revision,
            rules = rules,
            credentials = listOf(AccessCredentialSummary("credential_$id", "Sign-in", "active", lastUsedAt = lastUsedAt)),
            levelId = levelId,
        )

    private fun principal(id: String, name: String, grant: AccessGrantSummary, revokedAt: Long? = null) =
        AccessPrincipalSummary(id, name, "interactive", listOf(grant), revokedAt)

    private fun overview() = AccessOverview(
        principals = listOf(
            principal("principal_zed", "zed tablet", grant("grant_zed", 1, "level_capture", listOf(AccessGrantRule.notes()), null)),
            principal("principal_laptop", "Northstar laptop", grant("grant_laptop", 5, "level_research", researchRules, 2_000)),
            principal("principal_aurora", "Aurora phone", grant("grant_aurora", 1, "level_archive", archiveRules, null)),
            principal("principal_desk", "Desk agent", grant("grant_desk", 2, "level_research", researchRules, 3_000)),
            principal(
                "principal_gone",
                "Retired agent",
                grant("grant_gone", 1, "level_research", researchRules, 9_000),
                revokedAt = 1,
            ),
        ),
        sources = listOf(
            AccessSourceInstance("notes:fictional", "Fictional Notes"),
            AccessSourceInstance("files:fictional", "Project Files"),
        ),
        policyFamilies = listOf(AccessPolicyFamilySummary("policy_example", "Everyday", "3")),
        defaultPolicyFamilyId = "policy_example",
        levels = listOf(
            AccessLevelSummary("level_research", "Research", 3, researchRules, 2),
            AccessLevelSummary("level_capture", "Capture", 1, listOf(AccessGrantRule.notes()), 1),
            AccessLevelSummary("level_archive", "archive", 2, archiveRules, 1),
        ),
    )

    private val archiveRules get() = listOf(
        AccessGrantRule.direct(AccessSourceBoundary(AccessSourceMode.ALLOWLIST, listOf("files:fictional"))),
    )

    private companion object {
        /** The instant connection expiry is judged against. */
        const val NOW = 1_000_000L
    }

    private fun request() = AccessAuthorizationRequest(
        id = "request_example",
        approvalId = "approval_example",
        status = "pending",
        clientId = "client_example",
        clientName = "Fictional assistant",
        redirectOrigin = "http://127.0.0.1:10000",
        resource = "https://gateway.example.com/mcp",
        scope = "omnesis:access",
        expiresAt = 2_000_000_000_000,
        requiresAnswer = false,
    )
}
