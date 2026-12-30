// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.access

import androidx.compose.runtime.*
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextOverflow
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.*
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.semantics.SemanticsActions
import org.junit.Assert.assertTrue
import org.robolectric.shadows.ShadowDialog
import org.junit.Assert.assertEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertCountEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class SourceFilterEditorTest {
    @get:Rule val compose = createComposeRule()
    private val original = FilterIdentifier("phone", "+15550100123")
    private val ref = FilterRef.person("Maya", listOf(original))
    private val chats = readyField("extra.chatId", FilterRef.MEMBERSHIP, "chat", "chats")
    private val people = peopleField("phone", "email")
    private val policy = SourceFilter("scope-chat:one", FilterAudience("level-example", "answer"), listOf(FilterRule(listOf(ref), "hide")), "share")
    private val source = AccessSourceInstance("scope-chat:one", "Cedar account", filterable = true)
    private val preview = readyPreview(source.id, 10, 6, listOf(FilterPreviewItem(ref, "Maya", 3)), unmatchedText = "1 record can’t be matched to a person and stay hidden.")
    private fun editorWith(vararg fields: FilterEditorField) = FilterEditor(source.id, "scope-chat", fields = fields.toList())
    private fun gatewayOf(previewFor: suspend (SourceFilter) -> FilterPreview = { preview }, editor: FilterEditor = editorWith(people)) =
        FakeFilterGateway(editorFor = { editor }, previewFor = previewFor)
    private fun show(enabled: Boolean, gateway: FilterEditorGateway = gatewayOf(), frozen: Boolean = true, changed: (SourceFilter?) -> Unit = {}) {
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides frozen) {
                OmnesisTheme { SourceFilterEditor(source, "level-example", "answer", policy, enabled, gateway, onClose = {}, changed = changed) }
            }
        }
        compose.waitForIdle()
    }
    private fun reviewFilter() {
        compose.onNodeWithText("Continue").performClick()
        compose.onNodeWithText("Review filter").performClick()
        compose.waitForIdle()
    }
    @Test fun applyingKeepsTheSavedEntryAsItIs() {
        var saved: SourceFilter? = null
        show(true) { saved = it }
        reviewFilter()
        compose.onNodeWithText("Apply filter").performClick()
        assertEquals(listOf(original), saved!!.rules.single().match.single().identifiers)
    }
    @Test fun savedFiltersRemainVisibleWhenAuthoringIsDisabled() {
        show(false)
        compose.onNodeWithText("Apply filter").assertDoesNotExist()
        compose.onAllNodesWithText("Close")[0].assertIsEnabled()
        compose.onNodeWithText("Add item").assertDoesNotExist()
        compose.onNodeWithText("Remove filter").assertDoesNotExist()
    }
    @Test fun theReviewExplainsAnUnmatchedRecordWithoutRepeatingTheTotal() {
        show(true)
        reviewFilter()
        compose.onNodeWithText("Omnesis can’t tell whether 1 record matches this filter, so it stays hidden.").performScrollTo().assertExists()
        compose.onNodeWithText("1 record cannot be checked and stays hidden.").assertDoesNotExist()
        compose.onNodeWithText("missing up-to-date details", substring = true).assertDoesNotExist()
        compose.onNodeWithText("still syncing", substring = true).assertDoesNotExist()
        compose.onNodeWithText("couldn", substring = true).assertDoesNotExist()
    }
    @Test fun countsStillBeingWorkedOutNeverHoldUpApplyingAndArriveByThemselves() {
        var previews = 0
        var saved: SourceFilter? = null
        // Outside inspection mode, where a render stays as first drawn, so asking again runs as it does on a device.
        show(true, gatewayOf(previewFor = { if (++previews < 3) pendingPreview(1_000) else preview }), frozen = false) { saved = it }
        reviewFilter()
        compose.onNodeWithText("Counting…").assertExists()
        compose.onNodeWithText("Apply filter").assertIsEnabled()
        compose.onNodeWithText("Refresh", substring = true).assertDoesNotExist()
        val asked = previews
        compose.mainClock.advanceTimeBy(1_500)
        compose.waitForIdle()
        assertEquals(asked + 1, previews)
        compose.mainClock.advanceTimeBy(1_500)
        compose.waitForIdle()
        compose.onNodeWithText("Counting…").assertDoesNotExist()
        compose.onNodeWithText("shared").assertExists()
        val settled = previews
        compose.mainClock.advanceTimeBy(ACCESS_REFRESH_INTERVAL_MILLIS * 3)
        compose.waitForIdle()
        assertEquals(settled, previews)
        compose.onNodeWithText("Apply filter").performClick()
        assertEquals(policy.rules, saved!!.rules)
    }
    @Test fun anIncompleteAccountKeepsItsSavedRestrictionUntilAllContentIsExplicitlyChosen() {
        val needs = FilterFieldState(FilterFieldState.NEEDS_RESYNC, text = "Resync needed for chats.")
        val gateway = gatewayOf(editor = editorWith(people, chats.copy(state = needs)))
        var changes = 0
        show(true, gateway) { changes++ }
        compose.onNodeWithText("Only matching content").assertDoesNotExist()
        compose.onNodeWithText("Everything except matching content").assertDoesNotExist()
        compose.onNodeWithText("Continue").assertDoesNotExist()
        compose.onNodeWithText("Resync needed for chats.").assertExists()
        compose.onNodeWithText("Done").performClick()
        assertEquals(0, changes)
        compose.onNodeWithText("All content").performClick()
        compose.onNodeWithText("Choosing all content removes your saved filter.").assertExists()
        compose.onNodeWithText("Done").performClick()
        assertEquals(1, changes)
    }
    @Test fun aRunningResyncReopensAtModeAndUnlocksBothChoicesWhenEveryFieldIsReady() {
        var current = FilterFieldState(FilterFieldState.RESYNCING, processed = 5, total = 20, text = "Reading 5 of 20.")
        val gateway = FakeFilterGateway(editorFor = { editorWith(people, chats.copy(state = current)) }, previewFor = { preview })
        show(true, gateway, frozen = false)
        compose.onNodeWithText("Only matching content").assertDoesNotExist()
        compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo(.25f, 0f..1f))).assertExists()
        current = FilterFieldState(FilterFieldState.READY)
        compose.mainClock.advanceTimeBy(ACCESS_REFRESH_INTERVAL_MILLIS + 500)
        compose.waitForIdle()
        compose.onNodeWithText("Only matching content").assertExists()
        compose.onNodeWithText("Everything except matching content").assertExists()
        compose.onNodeWithText("Continue").assertIsEnabled()
    }
    @Test fun aFieldThatNeedsAResyncShowsTheGatewaysSentenceAndItsResyncStartsTheResync() {
        val needs = FilterFieldState(FilterFieldState.NEEDS_RESYNC, cost = "This reads about 75,000 messages a day.",
            text = "Chat filters need Cedar to be resynced. Your chats stay searchable meanwhile. This reads about 75,000 messages a day.")
        val resyncing = FilterFieldState(FilterFieldState.RESYNCING, processed = 212, total = 900, text = "Resyncing Cedar: 212 of about 900.")
        var current = needs
        val gateway = FakeFilterGateway(editorFor = { editorWith(chats.copy(state = current), people) })
        compose.setContent { CompositionLocalProvider(LocalInspectionMode provides true) { OmnesisTheme {
            SourceFilterPicker(source, gateway, onClose = {}, state = remember { SourceFilterPickerState("extra.chatId") }, nameFor = { "Cedar" }) {}
        } } }
        compose.waitForIdle()
        compose.onNodeWithText(needs.text!!).assertExists()
        compose.onNodeWithContentDescription("Search chats").assertDoesNotExist()
        current = resyncing
        compose.onNodeWithText("Resync Cedar").performClick()
        assertTrue(gateway.resynced.isEmpty())
        compose.onNodeWithText("This rereads the whole account", substring = true).assertExists()
        compose.onNodeWithText("Start resync").performClick()
        compose.waitForIdle()
        assertEquals(listOf(source.id), gateway.resynced)
        compose.onNodeWithText("Resyncing Cedar: 212 of about 900.").assertExists()
        compose.onNodeWithText("Resync Cedar").assertDoesNotExist()
        compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo(212f / 900f, 0f..1f))).assertExists()
        compose.onNodeWithText("People").assertDoesNotExist()
        compose.onNodeWithContentDescription("Search people").assertDoesNotExist()
    }
    @Test fun aFieldOnAnAccountsFirstReadShowsTheGatewaysCountWithoutABarOrAResync() {
        val first = FilterFieldState(FilterFieldState.RESYNCING, processed = 602, text = "Reading Cedar for the first time: 602 chats so far.")
        val gateway = FakeFilterGateway(editorFor = { editorWith(chats.copy(state = first), people) })
        compose.setContent { CompositionLocalProvider(LocalInspectionMode provides true) { OmnesisTheme {
            SourceFilterPicker(source, gateway, onClose = {}, state = remember { SourceFilterPickerState("extra.chatId") }, nameFor = { "Cedar" }) {}
        } } }
        compose.waitForIdle()
        compose.onNodeWithText("Reading Cedar for the first time: 602 chats so far.").assertExists()
        compose.onNodeWithText("Resync Cedar").assertDoesNotExist()
        compose.onNodeWithContentDescription("Search chats").assertDoesNotExist()
        compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo(0f, 0f..1f))).assertDoesNotExist()
        compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo(1f, 0f..1f))).assertDoesNotExist()
    }
    @Test fun fieldsWaitingOnTheSameResyncAreStatedOnceNamingThemAll() {
        val needs = { name: String -> FilterFieldState(FilterFieldState.NEEDS_RESYNC, text = "$name filters need Cedar to be resynced. Your chats stay searchable meanwhile.") }
        val gateway = FakeFilterGateway(editorFor = {
            editorWith(chats.copy(state = needs("Chat")), people.copy(state = needs("People"))).copy(resync = FilterEditorResync(FilterFieldState.NEEDS_RESYNC,
                listOf(chats.field, people.field), "Chat and people filters need Cedar to be resynced. Your chats stay searchable meanwhile."))
        })
        compose.setContent { CompositionLocalProvider(LocalInspectionMode provides true) { OmnesisTheme {
            SourceFilterPicker(source, gateway, onClose = {}, nameFor = { "Cedar" }) {}
        } } }
        compose.waitForIdle()
        compose.onNodeWithText("Chat and people filters need Cedar to be resynced. Your chats stay searchable meanwhile.").assertExists()
        compose.onAllNodesWithText("Resync Cedar").assertCountEquals(1)
        compose.onNodeWithText("Chats").assertDoesNotExist()
        compose.onNodeWithContentDescription("Search people").assertDoesNotExist()
        compose.onNodeWithText("Resync Cedar").performClick()
        assertTrue(gateway.resynced.isEmpty())
        compose.onNodeWithText("This rereads the whole account", substring = true).assertExists()
        compose.onNodeWithText("Start resync").performClick()
        compose.waitForIdle()
        assertEquals(listOf(source.id), gateway.resynced)
        compose.onNodeWithText("Resyncing Cedar…").assertExists()
    }
    @Test fun aFieldWaitingForItsListOrAnUpdateSaysSoAndOffersNothingToPress() {
        val states = listOf(
            FilterFieldState(FilterFieldState.LIST_PENDING, text = "Waiting for Cedar to send its list of chats."),
            FilterFieldState(FilterFieldState.COLLECTOR_BEHIND, devices = listOf(FilterDevice("dev_studio", "Studio Mac")), text = "Update Omnesis on Studio Mac to use these filters."),
            FilterFieldState(FilterFieldState.GATEWAY_BEHIND, text = "Update this Omnesis gateway to use these filters."),
            FilterFieldState("a-later-state"),
        )
        var current by mutableStateOf(states.first())
        compose.setContent { CompositionLocalProvider(LocalInspectionMode provides true) { OmnesisTheme {
            key(current) { SourceFilterPicker(source, FakeFilterGateway(editorFor = { editorWith(chats.copy(state = current)) }), onClose = {}, nameFor = { "Cedar" }) {} }
        } } }
        states.forEach { state ->
            current = state
            compose.waitForIdle()
            compose.onNodeWithText(state.text ?: "This version of Omnesis can’t use this filter yet.").assertExists()
            compose.onNodeWithText("Resync", substring = true).assertDoesNotExist()
        }
    }
    @Test fun aTypedAddressIsReadByTheGatewayAndItsRefusalShownAsItSays() {
        val refusal = "Enter a valid phone number. Include the international country code."
        var picked: List<FilterRef>? = null
        val gateway = FakeFilterGateway(editorFor = { editorWith(people) }, identifierFor = { type, value ->
            if (value.startsWith("+44")) FilterIdentifierCheck(error = refusal) else FilterIdentifierCheck(FilterIdentifier(type, "+15550100142"))
        })
        compose.setContent { CompositionLocalProvider(LocalInspectionMode provides true) { OmnesisTheme {
            SourceFilterPicker(source, gateway, onClose = {}) { picked = it }
        } } }
        compose.waitForIdle()
        compose.onNodeWithText("Add an email or phone number").performClick()
        compose.onNodeWithContentDescription("Phone number").performTextInput("+44 (0)7700 900123")
        compose.onNodeWithText("Add").performClick()
        compose.waitForIdle()
        compose.onNodeWithText(refusal).assertExists()
        compose.onNodeWithContentDescription("Phone number").performTextClearance()
        compose.onNodeWithContentDescription("Phone number").performTextInput("00 1 (555) 010-0142")
        compose.onNodeWithText("Add").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("1 selected").assertExists()
        compose.onNodeWithText("Review filter").performClick()
        assertEquals(listOf(FilterRef.person("+15550100142", listOf(FilterIdentifier("phone", "+15550100142")))), picked)
    }

    /** The approval's Data & privacy step on [page], over one filterable account that Answer and Direct both read. */
    private fun showConsent(page: AccessLevelPage, answer: Boolean = true, linked: Boolean = false, enabled: Boolean = true, saved: Boolean = false, edit: (AccessSourceInstance, AccessCapability) -> Unit = { _, _ -> }) {
        val request = AccessAuthorizationRequest(
            id = "request-example", approvalId = "approval-example", status = "pending", clientId = "client-example",
            clientName = "Fictional assistant", redirectOrigin = "https://example.com", resource = "https://gateway.example.com",
            scope = "read", expiresAt = 100_000, requiresAnswer = false,
        )
        val overview = AccessOverview(principals = emptyList(), sources = listOf(source), sourceFilters = SourceFiltersAvailability(enabled))
        val boundary = AccessSourceBoundary(AccessSourceMode.ALLOWLIST, listOf(source.id))
        val answerRule = AccessGrantRule.answer(boundary, AccessAnswerRelease.unreviewed())
            .copy(scopePolicies = if (saved) listOf(policy.copy(audience = FilterAudience(NEW_ACCESS_LEVEL_ID, "answer"))) else emptyList())
        val form = AccessAuthorizationForm.initial(request, overview).editing {
            it.copy(rules = listOfNotNull(answerRule.takeIf { answer }, AccessGrantRule.direct(boundary)), directSameAsAnswer = linked, requireAnswerPolicySelection = false)
        }
        compose.setContent {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme {
                    AccessAuthorizationContent(
                        state = AccessAuthorizationUiState(request = request, overview = overview, form = form, step = AccessAuthorizationStep.DATA, dataPage = page),
                        onClose = {}, onLookup = {}, onDecide = { _, _ -> }, onEditFilter = edit, clock = { 0L },
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun anApprovalOpensAnAccountFilterForTheCapabilityItsStepAsksAbout() {
        val calls = mutableListOf<Pair<String, AccessCapability>>()
        showConsent(AccessLevelPage.ANSWER_DATA) { source, capability -> calls += source.id to capability }
        compose.onNodeWithText("Which sources can Answer use?").assertExists()
        compose.onNodeWithContentDescription("Change Cedar account for Direct").assertDoesNotExist()
        compose.onNodeWithContentDescription("Change Cedar account for Answer").performClick()
        assertEquals(listOf(source.id to AccessCapability.ANSWER), calls)
    }

    @Test fun anApprovalWithSeparateDirectSourcesFiltersThemAsDirect() {
        val calls = mutableListOf<Pair<String, AccessCapability>>()
        showConsent(AccessLevelPage.DIRECT_CHOICE) { source, capability -> calls += source.id to capability }
        compose.onNodeWithText("Which sources can Direct read?").assertExists()
        compose.onNodeWithText("Choose different sources").assertIsSelected()
        compose.onNodeWithContentDescription("Change Cedar account for Direct").performClick()
        assertEquals(listOf(source.id to AccessCapability.DIRECT), calls)
    }

    @Test fun anApprovalWhoseDirectUsesAnswersSourcesListsThemWithoutASecondFilterEntry() {
        showConsent(AccessLevelPage.DIRECT_CHOICE, linked = true) { _, _ -> error("No filter is opened from Answer's list") }
        compose.onNodeWithText("Use same sources and filters as Answer").assertIsSelected()
        compose.onNodeWithText("Cedar account").assertExists()
        compose.onNodeWithText("Change").assertDoesNotExist()
    }

    @Test fun aDirectOnlyApprovalAsksForDirectsOwnAccounts() {
        val calls = mutableListOf<AccessCapability>()
        showConsent(AccessLevelPage.DIRECT_DATA, answer = false, linked = true) { _, capability -> calls += capability }
        compose.onNodeWithText("Use same sources and filters as Answer").assertDoesNotExist()
        compose.onNodeWithContentDescription("Change Cedar account for Direct").performClick()
        assertEquals(listOf(AccessCapability.DIRECT), calls)
    }

    @Test fun anApprovalOffersNoNewFilterWhileFilterEditingIsOff() {
        showConsent(AccessLevelPage.ANSWER_DATA, enabled = false) { _, _ -> error("No new filter action expected") }
        compose.onNodeWithText("Cedar account").assertExists()
        compose.onNodeWithText("Change").assertDoesNotExist()
    }

    @Test fun anApprovalKeepsTheEntryToASavedFilterAndTheAccountThatHoldsItWhileFilterEditingIsOff() {
        val calls = mutableListOf<AccessCapability>()
        showConsent(AccessLevelPage.ANSWER_DATA, enabled = false, saved = true) { _, capability -> calls += capability }
        // Unticking the account would drop a filter that cannot be put back.
        compose.onNodeWithText("Cedar account").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Change Cedar account for Answer").performClick()
        assertEquals(listOf(AccessCapability.ANSWER), calls)
    }

    @Test fun anApprovalCannotPointDirectAtAnswersSavedFilterWhileFilterEditingIsOff() {
        showConsent(AccessLevelPage.DIRECT_CHOICE, enabled = false, saved = true)
        compose.onNodeWithText("Use same sources and filters as Answer").assertIsNotEnabled()
        compose.onNodeWithText("Cedar account").assertIsEnabled()
        compose.onNodeWithText("Change").assertDoesNotExist()
    }

    @Test fun readOnlySavedLevelCannotCopyFiltersOrOfferAnUnfilteredDirectEntry() {
        val boundary = AccessSourceBoundary(AccessSourceMode.ALL, emptyList())
        val rules = listOf(AccessGrantRule.answer(boundary, AccessAnswerRelease.unreviewed()).copy(scopePolicies = listOf(policy)), AccessGrantRule.direct(boundary))
        val level = AccessLevelSummary("level-example", "Research assistant", 1, rules, 1)
        val overview = AccessOverview(principals = emptyList(), sources = listOf(source), levels = listOf(level), sourceFilters = SourceFiltersAvailability(false))
        val gateway = FakeFilterGateway()
        compose.setContent { OmnesisTheme {
            AccessHomeContent(AccessManagementState(overview, AccessLevelDraft.opening(level, overview)), gateway, onClose = {})
        } }
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Change Direct data").performClick()
        compose.onNodeWithText("Use same sources and filters as Answer").assertIsNotEnabled()
        compose.onNodeWithText("Change").assertDoesNotExist()
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithContentDescription("Change Answer data").performClick()
        compose.onNodeWithText("Change").assertIsEnabled()
    }

    @Test fun syncCoverageIsOptionalAndCanBeOpenedAndClosedWithoutRepeatingTheLegacyExplanation() {
        val coverage = "Only the active period is included."
        val result = preview.copy(tooOld = 1, unmatched = 0, unmatchedText = null,
            tooOldText = "One older record. $coverage", rereadLimit = coverage)
        compose.setContent { OmnesisTheme { androidx.compose.foundation.layout.Column { HiddenRecordLines(result) } } }
        compose.onNodeWithText("1 record is missing up-to-date details for this filter, so agents can’t see it.").assertExists()
        compose.onNodeWithText(coverage, substring = true).assertDoesNotExist()
        compose.onNodeWithText("What does this sync cover?").performClick()
        compose.onNodeWithText(coverage).assertIsDisplayed()
        compose.onNodeWithText("Hide sync details").performClick()
        compose.onNodeWithText(coverage).assertDoesNotExist()
    }

    @Test fun uncheckedSummaryInspectsRealPagesAndRepairIdentifiersRemainVisible() {
        val asked = mutableListOf<String?>()
        val gateway = FakeFilterGateway(uncheckedFor = { policy, after ->
            asked += after
            if (after == null) FilterUncheckedRecords(policy.sourceId, listOf(FilterUncheckedRecord("older", "Archive one", "older")), "page-two")
            else FilterUncheckedRecords(policy.sourceId, listOf(FilterUncheckedRecord("unknown", "Archive two", "unknown")))
        })
        val result = preview.copy(tooOld = 2, unmatched = 1, needsRepair = true,
            items = listOf(FilterPreviewItem(ref, "Saved entry", 0, unreadableIdentifiers = listOf("saved%20@example.org"))))
        compose.setContent { OmnesisTheme { androidx.compose.foundation.layout.Column { HiddenRecordLines(result, remember { gateway.editorSession() }, policy) } } }
        compose.onNodeWithText("3 records cannot be checked and stay hidden.").assertExists()
        compose.onNodeWithText("2 records are missing up-to-date details for this filter, so agents can’t see them.").assertExists()
        compose.onNodeWithText("Omnesis can’t tell whether 1 record matches this filter, so it stays hidden.").assertExists()
        compose.onNodeWithText("saved%20@example.org").assertExists()
        compose.onNodeWithText("Inspect hidden records").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Archive one").assertExists()
        compose.onNodeWithText("Outdated filter details").assertExists()
        compose.onNodeWithText("Load more").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Archive two").assertExists()
        compose.onNodeWithText("Missing filter details").assertExists()
        assertEquals(listOf(null, "page-two"), asked)
    }
    @Test fun pickingAnEquivalentRowCompletesTheGroupOnlyAfterExplicitToggle() {
        val saved = FilterRef.item(FilterRef.MEMBERSHIP, "extra.chatId", "old-id")
        val primary = saved.copy(id = "new-id")
        val gateway = FakeFilterGateway(editorFor = { editorWith(chats) }, optionsFor = {
            FilterOptions(source.id, chats.field, listOf(FilterOption(primary, "Workshop", count = 2, relatedRefs = listOf(saved))))
        })
        var selected = emptyList<FilterRef>()
        compose.setContent { OmnesisTheme { SourceFilterPicker(source, gateway, onClose = {}, initialSelection = listOf(saved)) { selected = it } } }
        compose.waitForIdle()
        compose.onNodeWithText("Workshop").performClick()
        compose.onNodeWithText("Review filter").performClick()
        assertEquals(listOf(saved, primary), selected)
    }
    @Test fun inspectorAndOpenDocumentHideCachedContentWhenPairingChanges() {
        val urls = mutableListOf<String>()
        val gateway = FakeFilterGateway(
            uncheckedFor = { draft, _ -> FilterUncheckedRecords(draft.sourceId, listOf(FilterUncheckedRecord("record-1", "Archive one", "older"))) },
            documentFor = { id -> DocumentDetail(id, "fictional", source.id, externalId = "example", title = "Archive detail", content = "Private body\n\n[External reference](https://example.org/readonly)", sourceCreatedAt = "2026-01-01T00:00:00Z") },
        )
        compose.setContent {
            CompositionLocalProvider(androidx.compose.ui.platform.LocalUriHandler provides object : androidx.compose.ui.platform.UriHandler {
                override fun openUri(uri: String) { urls += uri }
            }) { OmnesisTheme { FilterUncheckedSheet(remember { gateway.editorSession() }, policy) {} } }
        }
        compose.waitForIdle()
        compose.onNodeWithText("Archive one").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Private body", substring = true).assertExists()
        compose.onNodeWithContentDescription("Delete document").assertDoesNotExist()
        compose.onNodeWithText("External reference").performScrollTo().performClick()
        assertEquals(emptyList<String>(), urls)
        compose.runOnIdle { gateway.pairingCurrent.value = false }
        compose.waitForIdle()
        compose.onNodeWithText("Private body", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Archive one").assertDoesNotExist()
        compose.onNodeWithText("Gateway pairing changed. Close this inspector and reopen Access.").assertExists()
    }
    @Test fun aVeryLongTitleTakesTwoLinesInTheListOfUncheckedItems() {
        val long = "Workshop follow-up and every open question ".repeat(12).trim()
        val gateway = FakeFilterGateway(uncheckedFor = { draft, _ ->
            FilterUncheckedRecords(draft.sourceId, listOf(FilterUncheckedRecord("record-1", "Archive one", "older"), FilterUncheckedRecord("record-2", long, "older")))
        })
        compose.setContent { OmnesisTheme { FilterUncheckedSheet(remember { gateway.editorSession() }, policy) {} } }
        compose.waitForIdle()
        // The text engine of these tests does not break lines, so what it was asked for is read instead.
        val layout = mutableListOf<TextLayoutResult>().also { found ->
            compose.onNodeWithText(long, useUnmergedTree = true).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(found) }
        }.single().layoutInput
        assertEquals(2, layout.maxLines)
        assertEquals(TextOverflow.Ellipsis, layout.overflow)
    }
    @Test fun filterFooterActionsRemainInsideTheVisibleViewport() {
        show(true)
        fun assertPlatformWindow() {
            val window = requireNotNull(ShadowDialog.getLatestDialog().window)
            assertEquals(WindowManager.LayoutParams.MATCH_PARENT, window.attributes.width)
            assertEquals(WindowManager.LayoutParams.MATCH_PARENT, window.attributes.height)
        }
        assertPlatformWindow()
        compose.onNodeWithText("Continue").assertIsDisplayed()
        compose.onNodeWithText("Continue").performClick()
        compose.waitForIdle()
        assertPlatformWindow()
        compose.onNodeWithText("Review filter").assertIsDisplayed().performClick()
        compose.waitForIdle()
        assertPlatformWindow()
        compose.onNodeWithText("Apply filter").assertIsDisplayed()
    }
    @Test fun filterFooterRespectsClampedPlatformWindow() {
        show(true)
        fun assertFooter(label: String) {
            val window = requireNotNull(ShadowDialog.getLatestDialog().window)
            val decor = window.decorView
            val width = decor.resources.displayMetrics.widthPixels
            // The platform can fit a floating window between bars while configuration still
            // describes the whole display. Its incoming measure constraint is authoritative.
            val height = decor.resources.displayMetrics.heightPixels * 3 / 4
            compose.runOnIdle {
                decor.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
                decor.layout(0, 0, width, height)
            }
            compose.waitForIdle()
            val text = compose.onNodeWithText(label, useUnmergedTree = true).fetchSemanticsNode()
            var target = text
            while (!target.config.contains(SemanticsActions.OnClick)) target = requireNotNull(target.parent)
            for ((part, bounds) in listOf("text" to text.boundsInWindow, "hit target" to target.boundsInWindow)) {
                assertTrue("$label $part has visible area: $bounds", bounds.width > 0 && bounds.height > 0)
                assertTrue("$label $part stays inside the $width x $height window: $bounds",
                    bounds.left >= 0 && bounds.top >= 0 && bounds.right <= width && bounds.bottom <= height)
            }
        }
        assertFooter("Continue")
        compose.onNodeWithText("Continue").performClick()
        compose.waitForIdle()
        assertFooter("Review filter")
        compose.onNodeWithText("Review filter").performClick()
        compose.waitForIdle()
        assertFooter("Apply filter")
    }
    @Test fun treeSearchResultsShowDistinctParentPaths() {
        val field = readyField("extra.folderIds", FilterRef.TREE, "folder", "folders", picker = "tree")
        val gateway = FakeFilterGateway(editorFor = { editorWith(field) }, optionsFor = {
            FilterOptions(source.id, field.field, listOf(
                FilterOption(FilterRef.item(FilterRef.TREE, field.field, "north"), "Reports", count = 1, path = listOf("North", "Reports")),
                FilterOption(FilterRef.item(FilterRef.TREE, field.field, "south"), "Reports", count = 2, path = listOf("South", "Reports")),
            ))
        })
        compose.setContent { OmnesisTheme { SourceFilterPicker(source, gateway, onClose = {}, state = remember { SourceFilterPickerState(field.field).apply { query = "Reports" } }) {} } }
        compose.waitForIdle()
        compose.onNodeWithText("North").assertIsDisplayed()
        compose.onNodeWithText("South").assertIsDisplayed()
    }
}
