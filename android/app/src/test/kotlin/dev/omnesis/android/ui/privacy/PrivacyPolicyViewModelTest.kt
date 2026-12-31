// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.lifecycle.SavedStateHandle
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.AccessAnswerRelease
import dev.omnesis.android.transport.dto.AccessCapability
import dev.omnesis.android.transport.dto.AccessGrantRule
import dev.omnesis.android.transport.dto.AccessGrantSummary
import dev.omnesis.android.transport.dto.AccessLevelDevice
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.AccessPrincipalSummary
import dev.omnesis.android.transport.dto.AccessSourceBoundary
import dev.omnesis.android.transport.dto.AccessSourceMode
import dev.omnesis.android.transport.dto.PrivacyPolicyDeletion
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyFamilySummary
import dev.omnesis.android.transport.dto.PrivacyPolicyHistoryPage
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplate
import dev.omnesis.android.transport.dto.PrivacyPolicyVersion
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/**
 * Changing policies: what happens when the text changed in between, what a refusal leaves on
 * screen, and what a gateway that takes no changes from phones offers.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrivacyPolicyViewModelTest {
    private val family = "policy-work-safe"
    private val gateway = FakePolicyGateway(PrivacyPolicyDocument("old", "r1", familyId = family, familyName = "Work safe"))
    private val drafts = PrivacyPolicyDraftStore()

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    private fun open(handle: SavedStateHandle = SavedStateHandle(mapOf("familyId" to family))) =
        PrivacyPolicyViewModel(handle, gateway, drafts).also { it.load() }

    private fun conflict() = GatewayException.ServerError(409, "changed", "PRIVACY_POLICY_CONFLICT")

    private fun PolicyNotice?.id() = (this?.message as? PolicyMessage.Own)?.id

    @Test fun savingNamesTheRevisionOnScreenAndEndsTheDraft() {
        val vm = open()
        vm.edit()
        assertFalse(vm.state.value.canReview)
        vm.write("new")
        vm.review()
        assertEquals(PrivacyPolicyPage.REVIEW, vm.state.value.page)
        vm.save()
        assertEquals(listOf("save new over r1"), gateway.writes)
        assertEquals("new", vm.state.value.policy?.policy)
        assertNull(vm.state.value.draft)
        assertNull(drafts[gateway.address, family])
        assertEquals(PrivacyPolicyPage.READ, vm.state.value.page)
        assertEquals(R.string.policy_saved, vm.state.value.notice.id())
    }

    @Test fun aPolicyChangedElsewhereKeepsTheDraftAndAsksForAnotherReview() {
        val vm = open()
        vm.edit()
        vm.write("mine")
        vm.review()
        gateway.refusal = conflict()
        gateway.saved = gateway.saved.copy(policy = "theirs", revision = "r2")
        vm.save()

        assertEquals("nothing is sent again on its own", 1, gateway.writes.size)
        with(vm.state.value) {
            assertEquals("mine", editedText)
            assertEquals("theirs", policy?.policy)
            assertTrue(draftIsStale)
            assertEquals(PrivacyPolicyPage.REVIEW, page)
            assertFalse(busy)
        }
        vm.save()
        assertEquals("save mine over r2", gateway.writes.last())
        assertNull(vm.state.value.draft)
    }

    @Test fun aPolicyChangedElsewhereIsNoticedWhileItIsEditedButNotUnderAReview() {
        val vm = open()
        vm.edit()
        vm.write("mine")
        gateway.saved = gateway.saved.copy(policy = "theirs", revision = "r2")
        vm.reread()
        assertTrue(vm.state.value.draftIsStale)
        assertEquals("mine", vm.state.value.editedText)
        vm.review()
        gateway.saved = gateway.saved.copy(policy = "theirs again", revision = "r3")
        vm.reread()
        assertEquals("r2", vm.state.value.policy?.revision)
    }

    @Test fun aRereadThatFailsSaysNothing() {
        val vm = open()
        gateway.readFailure = GatewayException.Network(IOException("gone"))
        vm.reread()
        assertNull(vm.state.value.error)
        assertEquals("old", vm.state.value.policy?.policy)
    }

    @Test fun aSaveWhoseAnswerWasLostIsRecognisedOnTheNextTry() {
        val vm = open()
        vm.write("mine")
        vm.review()
        gateway.refusal = conflict()
        gateway.saved = gateway.saved.copy(policy = "mine", revision = "r2")
        vm.save()
        assertNull(vm.state.value.draft)
        assertEquals(R.string.policy_saved, vm.state.value.notice.id())
    }

    @Test fun aFailedReloadAfterAConflictStillKeepsTheDraft() {
        val vm = open()
        vm.write("mine")
        vm.review()
        gateway.refusal = conflict()
        gateway.readFailure = GatewayException.Network(IOException("gone"))
        vm.save()
        assertEquals("mine", vm.state.value.editedText)
        assertEquals(R.string.policy_conflict_refresh, vm.state.value.notice.id())
    }

    @Test fun aRefusedSaveIsNeverShownAsSaved() {
        val vm = open()
        vm.write("mine")
        vm.review()
        gateway.refusal = GatewayException.Forbidden()
        vm.save()
        assertEquals("old", vm.state.value.policy?.policy)
        assertEquals("mine", vm.state.value.draft?.text)
        assertEquals(PolicyNotice(R.string.policy_error_forbidden, failed = true), vm.state.value.notice)
    }

    @Test fun savingWaitsUntilTheOwnerCanSeeWhoItReaches() {
        val vm = open()
        vm.write("mine")
        gateway.overviewFailure = IOException("offline")
        vm.review()
        vm.save()
        assertTrue(gateway.writes.isEmpty())
        gateway.overviewFailure = null
        vm.loadAccess()
        assertTrue(vm.state.value.canSave)
    }

    @Test fun aDraftReturnsWhenThePolicyIsOpenedAgain() {
        open().write("mine")
        gateway.saved = gateway.saved.copy(policy = "theirs", revision = "r2")
        val again = open()
        assertEquals("mine", again.state.value.editedText)
        assertTrue(again.state.value.draftIsStale)
        again.discardDraft()
        assertEquals("theirs", again.state.value.editedText)
        assertNull(drafts[gateway.address, family])
    }

    @Test fun aDraftOutlivesTheProcess() {
        val handle = SavedStateHandle(mapOf("familyId" to family))
        open(handle).write("mine")
        drafts[gateway.address, family] = null
        assertEquals("mine", open(handle).state.value.editedText)
    }

    @Test fun onlyTextTheGatewayAcceptsCanBeReviewed() {
        val vm = open()
        vm.write("  \n")
        assertFalse(vm.state.value.canReview)
        vm.write("a".repeat(PrivacyPolicyLimits.TEXT + 1))
        assertFalse(vm.state.value.canReview)
        vm.write("old")
        assertNull("typing back the saved text leaves nothing to save", vm.state.value.draft)
        assertTrue(PrivacyPolicyLimits.acceptsName(" Desk "))
        assertFalse(PrivacyPolicyLimits.acceptsName("n".repeat(121)))
    }

    @Test fun restoringAPolicyThatChangedMeanwhileChangesNothingAndSaysSo() {
        val vm = open()
        vm.openHistory()
        vm.openVersion(1)
        assertEquals("text of 1", vm.state.value.opened?.text)
        gateway.refusal = conflict()
        gateway.saved = gateway.saved.copy(policy = "theirs", revision = "r2")
        vm.restore()
        assertEquals("theirs", vm.state.value.policy?.policy)
        assertEquals(PrivacyPolicyPage.VERSION, vm.state.value.page)
        assertEquals(R.string.policy_restore_conflict, vm.state.value.notice.id())
        vm.restore()
        assertEquals("restore 1 over r2", gateway.writes.last())
        assertEquals(PrivacyPolicyPage.READ, vm.state.value.page)
    }

    @Test fun olderVersionsAreAddedBelowTheOnesShown() {
        val vm = open()
        vm.openHistory()
        assertEquals(listOf(2), vm.state.value.versions?.map { it.familyVersion })
        vm.loadVersions(older = true)
        assertEquals(listOf(2, 1), vm.state.value.versions?.map { it.familyVersion })
        assertNull(vm.state.value.olderVersionsBefore)
    }

    @Test fun aTakenNameIsRefusedInTheAppsOwnWords() {
        val vm = open()
        gateway.refusal = GatewayException.ServerError(409, "taken", "POLICY_NAME_TAKEN")
        vm.rename("Household")
        assertEquals("Work safe", vm.state.value.familyName)
        assertEquals(R.string.policy_error_name_taken, vm.state.value.notice.id())
        vm.rename(" Household ")
        assertEquals("Household", vm.state.value.familyName)
    }

    @Test fun aBlankOrOverlongNameIsNeverSent() {
        val vm = open()
        listOf("   ", "n".repeat(PrivacyPolicyLimits.NAME + 1)).forEach {
            vm.rename(it)
            vm.duplicate(it)
        }
        assertEquals("Work safe", vm.state.value.familyName)
        assertEquals(family, vm.state.value.familyId)
    }

    @Test fun aCopyOpensInPlaceOfTheOriginalWhoseDraftStays() {
        val vm = open()
        vm.write("mine")
        vm.duplicate("Work safe copy")
        with(vm.state.value) {
            assertEquals("copy", familyId)
            assertEquals("Work safe copy", familyName)
            assertNull(draft)
            assertFalse(busy)
        }
        assertEquals("mine", drafts[gateway.address, family]?.text)
    }

    @Test fun deletingChecksWhoUsesThePolicyFirst() {
        val vm = open()
        gateway.summary = gateway.summary.copy(deletion = PrivacyPolicyDeletion.Blocked("In use."))
        vm.askToDelete()
        assertEquals(PolicyDeletionPrompt.Blocked(PolicyMessage.Gateway("In use.")), vm.state.value.deletion)
        gateway.summary = gateway.summary.copy(deletion = PrivacyPolicyDeletion.Allowed)
        vm.askToDelete()
        assertEquals(PolicyDeletionPrompt.Confirm, vm.state.value.deletion)
        gateway.refusal = GatewayException.NotFound()
        vm.delete()
        assertTrue("one someone else deleted is gone too", vm.state.value.deleted)
    }

    @Test fun aGatewayThatTakesNoChangesFromPhonesStillShowsThePolicy() {
        gateway.editability = PrivacyPolicyEditability.NEEDS_UPDATE
        val vm = open()
        assertEquals("old", vm.state.value.policy?.policy)
        assertEquals(PrivacyPolicyEditability.NEEDS_UPDATE, vm.state.value.editability)
        gateway.editability = PrivacyPolicyEditability.UNKNOWN
        vm.load()
        assertEquals("an unanswered question changes nothing", PrivacyPolicyEditability.NEEDS_UPDATE, vm.state.value.editability)
    }

    @Test fun aFailedRefreshKeepsTheTextAndTheDraft() {
        val vm = open()
        vm.write("mine")
        gateway.readFailure = GatewayException.Network(IOException("offline"))
        vm.load()
        assertEquals("old", vm.state.value.policy?.policy)
        assertEquals("mine", vm.state.value.editedText)
        assertNotNull(vm.state.value.error)
    }

    @Test fun aLinkWithoutAPolicyIsAnErrorRatherThanARequest() {
        assertTrue(open(SavedStateHandle()).state.value.error is MissingPolicyFamilyException)
    }

    // --- Who a policy governs ---

    private fun overview(release: AccessAnswerRelease, defaultFamily: String? = null): AccessOverview {
        val rules = listOf(
            AccessGrantRule(AccessCapability.ANSWER, AccessSourceBoundary(AccessSourceMode.ALL, emptyList()), release),
        )
        fun app(name: String, level: String?, expiresAt: Long? = null) = AccessPrincipalSummary(
            "p-$name", name, "interactive",
            listOf(AccessGrantSummary(name, name, 1, rules, emptyList(), expiresAt = expiresAt, levelId = level)),
        )
        return AccessOverview(
            principals = listOf(app("Studio", "work"), app("Lapsed", "work", expiresAt = 1), app("Older", null)),
            sources = emptyList(),
            defaultPolicyFamilyId = defaultFamily,
            levels = listOf(
                AccessLevelSummary("work", "Work", 1, rules, 1, listOf(AccessLevelDevice("d", "Desk assistant", "integration"))),
            ),
        )
    }

    @Test fun affectedAccessListsLiveUsersAndConnectionsWithoutALevel() {
        val used = PrivacyPolicyAffectedAccess.of(overview(AccessAnswerRelease.reviewed(family)), family)
        assertEquals(listOf(PrivacyPolicyAffectedAccess.Level("Work", listOf("Studio", "Desk assistant"))), used.levels)
        assertEquals(listOf("Older"), used.connections)
        assertTrue(PrivacyPolicyAffectedAccess.of(overview(AccessAnswerRelease.unreviewed()), family).isEmpty)
    }

    @Test fun deletionIsOfferedOnlyWhenNothingUsesThePolicy() {
        val unused = overview(AccessAnswerRelease.unreviewed())
        val free = PrivacyPolicyFamilySummary(family, deletion = PrivacyPolicyDeletion.Allowed)
        fun blocker(summary: PrivacyPolicyFamilySummary?, overview: AccessOverview?) =
            (privacyPolicyDeletionBlocker(family, summary, overview) as PolicyMessage.Own?)?.id
        assertNull(blocker(free, unused))
        assertEquals(R.string.policy_unverified_delete_blocked, blocker(free.copy(deletion = PrivacyPolicyDeletion.Unreported), unused))
        assertEquals(R.string.policy_unverified_delete_blocked, blocker(null, null))
        assertEquals(R.string.policy_default_delete_blocked, blocker(free, overview(AccessAnswerRelease.unreviewed(), family)))
        assertEquals(R.string.policy_used_delete_blocked, blocker(free, overview(AccessAnswerRelease.reviewed(family))))
    }

    // --- The library ---

    @Test fun theLibraryOffersANewPolicyOnlyWhereTheGatewayTakesOne() {
        gateway.editability = PrivacyPolicyEditability.NEEDS_UPDATE
        val vm = PoliciesListViewModel(gateway)
        vm.reload()
        assertEquals(1, vm.state.value.policies.size)
        assertEquals(PrivacyPolicyEditability.NEEDS_UPDATE, vm.state.value.editability)
    }

    @Test fun aNewPolicyStartsFromTheDefaultTemplate() {
        val vm = PrivacyPolicyCreateViewModel(gateway)
        assertEquals("balanced", vm.state.value.templateId)
        assertFalse(vm.state.value.canCreate)
        vm.name(" Travel desk ")
        gateway.refusal = GatewayException.ServerError(409, "taken", "POLICY_NAME_TAKEN")
        vm.create()
        assertEquals(PolicyMessage.Own(R.string.policy_error_name_taken), vm.state.value.failure)
        vm.create()
        assertEquals("create Travel desk from balanced", gateway.writes.last())
        assertNotNull(vm.state.value.created)
        vm.reset()
        assertNull(vm.state.value.created)
        assertEquals("", vm.state.value.name)
    }
}

/** A gateway holding one policy. A [refusal] answers the next write only. */
internal class FakePolicyGateway(var saved: PrivacyPolicyDocument) : PrivacyPolicyGateway {
    val writes = mutableListOf<String>()
    var refusal: Exception? = null
    var readFailure: Exception? = null
    var overviewFailure: Exception? = null
    var editability = PrivacyPolicyEditability.ALLOWED
    var summary = PrivacyPolicyFamilySummary(id = saved.familyId.orEmpty(), name = saved.familyName.orEmpty())

    override val address = "https://gateway.example.test"
    override suspend fun editability() = editability
    override suspend fun policy(id: String): PrivacyPolicyDocument = readFailure?.let { throw it } ?: saved
    override suspend fun families() = listOf(summary)
    override suspend fun overview(): AccessOverview = overviewFailure?.let { throw it } ?: AccessOverview(emptyList(), emptyList())
    override suspend fun templates() = listOf(
        PrivacyPolicyTemplate("strict", "Strict"),
        PrivacyPolicyTemplate("balanced", "Balanced", isDefault = true),
    )

    private fun write(what: String, next: () -> PrivacyPolicyDocument): PrivacyPolicyDocument {
        writes += what
        refusal?.let { refusal = null; throw it }
        return next()
    }

    override suspend fun create(name: String, templateId: String) =
        write("create $name from $templateId") { PrivacyPolicyDocument("t", "n1", familyId = "new", familyName = name) }
    override suspend fun save(id: String, policy: String, expectedRevision: String) =
        write("save $policy over $expectedRevision") { saved.copy(policy = policy, revision = "$expectedRevision+").also { saved = it } }
    override suspend fun rename(id: String, name: String) =
        write("rename $name") { saved.copy(familyName = name).also { saved = it } }
    override suspend fun duplicate(id: String, name: String) =
        write("duplicate $name") { saved.copy(familyId = "copy", familyName = name) }
    override suspend fun delete(id: String) { write("delete $id") { saved } }
    override suspend fun history(id: String, beforeVersion: Int?) =
        if (beforeVersion == null) {
            PrivacyPolicyHistoryPage(listOf(PrivacyPolicyVersion(2, "r1")), PrivacyPolicyHistoryPage.PageInfo(2))
        } else {
            PrivacyPolicyHistoryPage(listOf(PrivacyPolicyVersion(1, "r0")))
        }
    override suspend fun versionText(id: String, version: Int) = "text of $version"
    override suspend fun restore(id: String, version: Int, expectedRevision: String) =
        write("restore $version over $expectedRevision") { saved.copy(policy = "text of $version", revision = "$expectedRevision+").also { saved = it } }
}
