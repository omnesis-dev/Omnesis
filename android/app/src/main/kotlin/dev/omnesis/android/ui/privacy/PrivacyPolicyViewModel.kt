// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyVersion
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** What the policy screen shows; every page but [READ] goes back to the one it was opened from. */
enum class PrivacyPolicyPage { READ, EDIT, REVIEW, HISTORY, VERSION }

/** One saved version open on screen. [text] is null until it is read. */
data class OpenedPolicyVersion(val version: Int, val text: String? = null, val error: Throwable? = null)

/** What asking to delete a policy came to: confirm it, or hear why it cannot be done. */
sealed interface PolicyDeletionPrompt {
    data object Confirm : PolicyDeletionPrompt
    data class Blocked(val reason: PolicyMessage) : PolicyDeletionPrompt
}

data class PrivacyPolicyUiState(
    val loading: Boolean = true,
    /** The family's name as the gateway gives it, or as the caller knew it. */
    val familyName: String? = null,
    val policy: PrivacyPolicyDocument? = null,
    /** Beside a [policy] this is a failed refresh: the text stays. */
    val error: Throwable? = null,
    val familyId: String? = null,
    val editability: PrivacyPolicyEditability = PrivacyPolicyEditability.UNKNOWN,
    val page: PrivacyPolicyPage = PrivacyPolicyPage.READ,
    /** The owner's unsaved text, while it differs from the saved one. */
    val draft: PrivacyPolicyDraft? = null,
    /** A change is on its way to the gateway. */
    val busy: Boolean = false,
    val notice: PolicyNotice? = null,
    /** Who the policy governs, while it could be read. */
    val overview: AccessOverview? = null,
    val loadingAccess: Boolean = false,
    val versions: List<PrivacyPolicyVersion>? = null,
    val olderVersionsBefore: Int? = null,
    val loadingVersions: Boolean = false,
    val versionsError: Throwable? = null,
    val opened: OpenedPolicyVersion? = null,
    val deletion: PolicyDeletionPrompt? = null,
    /** The policy is gone from the library, so its screen closes. */
    val deleted: Boolean = false,
) {
    /** The text the editor shows. */
    val editedText: String get() = draft?.text ?: policy?.policy.orEmpty()

    /** Whether the policy changed after the draft was started. */
    val draftIsStale: Boolean get() = draft != null && policy != null && draft.baseRevision != policy.revision

    val canReview: Boolean get() = draft != null && policy != null && !busy && PrivacyPolicyLimits.acceptsText(draft.text)

    /** Saving waits until the owner can see who it reaches. */
    val canSave: Boolean get() = canReview && overview != null
}

/**
 * The `policies/{familyId}` route: one policy, the owner's draft over it, and its versions. A route
 * that names no family — a malformed link — reads as an error rather than a request.
 *
 * Every write that changes the text names the revision on screen. When the gateway answers that the
 * policy changed in between, the newer text is loaded, the draft stays, and saving again means
 * reviewing the draft against that newer text.
 */
@HiltViewModel
class PrivacyPolicyViewModel @Inject constructor(
    private val savedStateHandle: SavedStateHandle,
    private val gateway: PrivacyPolicyGateway,
    private val drafts: PrivacyPolicyDraftStore,
) : ViewModel() {
    private val _state = MutableStateFlow(
        PrivacyPolicyUiState(
            familyId = savedStateHandle.get<String>(FAMILY_ID)?.trim()?.takeIf { it.isNotEmpty() },
            familyName = savedStateHandle.get<String>(NAME)?.trim()?.takeIf { it.isNotEmpty() },
        ),
    )
    val state = _state.asStateFlow()
    private var address: String? = null
    private var generation = 0L
    private var versionsGeneration = 0L

    /** Reads the policy, now and each time the screen resumes. A draft stays over whatever it says. */
    fun load() = load(quiet = false)

    /**
     * Keeps the policy current while it is read or edited. A read that fails says nothing: the text was read a
     * moment ago. It pauses on a review and on one version, since what is saved from there is what the owner
     * compared, and the gateway refuses it over a newer text.
     */
    fun reread() {
        val shown = _state.value
        if (shown.policy == null || shown.page == PrivacyPolicyPage.REVIEW || shown.page == PrivacyPolicyPage.VERSION) return
        load(quiet = true)
    }

    private fun load(quiet: Boolean) {
        val familyId = _state.value.familyId
        if (familyId == null) {
            _state.update { it.copy(loading = false, error = MissingPolicyFamilyException()) }
            return
        }
        if (_state.value.busy) return
        val request = ++generation
        _state.update { it.copy(loading = it.policy == null, error = if (it.policy == null) null else it.error) }
        viewModelScope.launch {
            val editability = async { gateway.editability() }
            val read = attempt {
                address = gateway.address
                gateway.policy(familyId)
            }
            if (request == generation) {
                read.fold(
                    onSuccess = { fresh ->
                        val shown = _state.value
                        val versionsAreOld = shown.versions != null && shown.policy?.revision != fresh.revision
                        val saved = drafts[address.orEmpty(), familyId] ?: restoredDraft(familyId)
                        _state.update { it.showing(fresh).copy(loading = false, error = null, draft = it.draft ?: saved) }
                        settleDraft()
                        if (versionsAreOld) loadVersions()
                    },
                    onFailure = { failure -> if (!quiet) _state.update { it.copy(loading = false, error = failure) } },
                )
            }
            val allowed = editability.await()
            // An unanswered question does not take back what the gateway said before.
            if (allowed != PrivacyPolicyEditability.UNKNOWN) _state.update { it.copy(editability = allowed) }
        }
    }

    // --- Pages ---

    fun edit() = _state.update { it.copy(page = PrivacyPolicyPage.EDIT, notice = null) }

    /** Shows what the draft changes and for whom. */
    fun review() {
        if (!_state.value.canReview) return
        _state.update { it.copy(page = PrivacyPolicyPage.REVIEW, notice = null, overview = null) }
        loadAccess()
    }

    fun openHistory() {
        _state.update { it.copy(page = PrivacyPolicyPage.HISTORY, notice = null) }
        loadVersions()
    }

    fun openVersion(version: Int) {
        _state.update { it.copy(page = PrivacyPolicyPage.VERSION, notice = null) }
        loadVersion(version)
    }

    fun loadVersion(version: Int) {
        val familyId = _state.value.familyId ?: return
        _state.update { it.copy(opened = OpenedPolicyVersion(version)) }
        viewModelScope.launch {
            val read = attempt { gateway.versionText(familyId, version) }
            _state.update { current ->
                if (current.opened?.version != version) current
                else current.copy(opened = OpenedPolicyVersion(version, read.getOrNull(), read.exceptionOrNull()))
            }
        }
    }

    /** Goes to the page this one was opened from; false when that is the screen before this one. */
    fun back(): Boolean {
        val previous = when (_state.value.page) {
            PrivacyPolicyPage.READ -> return false
            PrivacyPolicyPage.EDIT, PrivacyPolicyPage.HISTORY -> PrivacyPolicyPage.READ
            PrivacyPolicyPage.REVIEW -> PrivacyPolicyPage.EDIT
            PrivacyPolicyPage.VERSION -> PrivacyPolicyPage.HISTORY
        }
        if (!_state.value.busy) _state.update { it.copy(page = previous, notice = null, opened = null) }
        return true
    }

    /** Reads who the policy governs, for the review. */
    fun loadAccess() {
        _state.update { it.copy(loadingAccess = true) }
        viewModelScope.launch {
            val overview = attempt { gateway.overview() }.getOrNull()
            _state.update { it.copy(loadingAccess = false, overview = overview) }
        }
    }

    fun loadVersions(older: Boolean = false) {
        val current = _state.value
        val familyId = current.familyId ?: return
        if (older && (current.olderVersionsBefore == null || current.loadingVersions)) return
        val request = ++versionsGeneration
        _state.update { it.copy(loadingVersions = true, versionsError = null) }
        viewModelScope.launch {
            val read = attempt { gateway.history(familyId, if (older) current.olderVersionsBefore else null) }
            if (request != versionsGeneration) return@launch
            _state.update { state ->
                read.fold(
                    onSuccess = { page ->
                        state.copy(
                            loadingVersions = false,
                            versions = if (older) state.versions.orEmpty() + page.versions else page.versions,
                            olderVersionsBefore = page.pageInfo.nextBeforeVersion,
                        )
                    },
                    onFailure = { state.copy(loadingVersions = false, versionsError = it) },
                )
            }
        }
    }

    // --- The draft ---

    fun write(text: String) {
        val current = _state.value
        val policy = current.policy ?: return
        setDraft(
            if (text == policy.policy) null
            else PrivacyPolicyDraft(text, current.draft?.baseRevision ?: policy.revision),
        )
    }

    fun discardDraft() {
        setDraft(null)
        _state.update { it.copy(page = PrivacyPolicyPage.READ) }
    }

    // --- Changes ---

    fun save() {
        val current = _state.value
        val familyId = current.familyId ?: return
        val policy = current.policy ?: return
        val draft = current.draft ?: return
        if (!current.canSave) return
        change {
            val conflicted = send(familyId) { gateway.save(familyId, draft.text, policy.revision) }
            // The newer text already says what the draft says: an earlier save landed and its answer was lost.
            if (!conflicted || _state.value.draft == null) {
                _state.update {
                    it.copy(page = PrivacyPolicyPage.READ, notice = PolicyNotice(R.string.policy_saved, failed = false))
                }
            }
        }
    }

    /** Copies the version on screen into a new current version, which also ends the draft. */
    fun restore() {
        val current = _state.value
        val familyId = current.familyId ?: return
        val policy = current.policy ?: return
        val version = current.opened?.version ?: return
        change {
            val conflicted = send(familyId) { gateway.restore(familyId, version, policy.revision) }
            if (conflicted) {
                _state.update { it.copy(notice = PolicyNotice(R.string.policy_restore_conflict, failed = true)) }
                loadVersions()
            } else {
                _state.update {
                    it.copy(
                        page = PrivacyPolicyPage.READ,
                        opened = null,
                        notice = PolicyNotice(R.string.policy_restored, version, failed = false),
                    )
                }
            }
        }
    }

    fun rename(name: String) {
        val familyId = _state.value.familyId ?: return
        val trimmed = name.trim()
        if (!PrivacyPolicyLimits.acceptsName(trimmed) || trimmed == _state.value.familyName) return
        change {
            val renamed = gateway.rename(familyId, trimmed)
            _state.update { it.copy(familyName = renamed.familyName ?: trimmed) }
        }
    }

    /** Copies the policy as it is saved, and shows the copy in its place. */
    fun duplicate(name: String) {
        val familyId = _state.value.familyId ?: return
        val trimmed = name.trim()
        if (!PrivacyPolicyLimits.acceptsName(trimmed)) return
        change {
            val copy = gateway.duplicate(familyId, trimmed)
            val copyId = copy.familyId
            if (copyId == null) {
                _state.update { it.copy(notice = PolicyNotice(R.string.policy_copy_in_list, failed = false)) }
                return@change
            }
            generation += 1
            savedStateHandle[FAMILY_ID] = copyId
            savedStateHandle[NAME] = copy.familyName ?: trimmed
            clearSavedDraft()
            _state.update {
                PrivacyPolicyUiState(
                    loading = false,
                    familyId = copyId,
                    familyName = copy.familyName ?: trimmed,
                    policy = copy,
                    editability = it.editability,
                    busy = true,
                    notice = PolicyNotice(R.string.policy_copy_opened, failed = false),
                )
            }
        }
    }

    /** Checks who uses the policy now, so the owner hears why before confirming anything. */
    fun askToDelete() {
        val familyId = _state.value.familyId ?: return
        change {
            val (summary, overview) = coroutineScope {
                val families = async { attempt { gateway.families() } }
                val overview = async { attempt { gateway.overview() } }
                families.await().getOrNull()?.firstOrNull { it.id == familyId } to overview.await().getOrNull()
            }
            val blocker = privacyPolicyDeletionBlocker(familyId, summary, overview)
            _state.update {
                it.copy(deletion = blocker?.let(PolicyDeletionPrompt::Blocked) ?: PolicyDeletionPrompt.Confirm)
            }
        }
    }

    fun dismissDeletion() = _state.update { it.copy(deletion = null) }

    fun delete() {
        val familyId = _state.value.familyId ?: return
        dismissDeletion()
        change {
            try {
                gateway.delete(familyId)
            } catch (_: GatewayException.NotFound) {
                // Someone else deleted it first: the owner has what they asked for.
            }
            setDraft(null)
            _state.update { it.copy(deleted = true) }
        }
    }

    // --- Private ---

    /** Runs one change at a time, and says why when the gateway refuses it. */
    private fun change(work: suspend () -> Unit) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, notice = null) }
        viewModelScope.launch {
            attempt { work() }.onFailure { failure ->
                _state.update { it.copy(notice = PolicyNotice(privacyPolicyFailure(failure), failed = true)) }
            }
            _state.update { it.copy(busy = false) }
        }
    }

    /** Sends new text. Returns whether the gateway held a newer version, which is then on screen under the draft. */
    private suspend fun send(familyId: String, request: suspend () -> PrivacyPolicyDocument): Boolean {
        // A read already on its way must not put the older text back over what this writes.
        generation += 1
        val conflicted = try {
            val saved = request()
            _state.update { it.showing(saved) }
            setDraft(null)
            false
        } catch (error: GatewayException.ServerError) {
            if (!isPrivacyPolicyConflict(error)) throw error
            val latest = attempt { gateway.policy(familyId) }.getOrElse { throw PolicyChangedException() }
            _state.update { it.showing(latest) }
            settleDraft()
            true
        }
        _state.update { it.copy(versions = null, olderVersionsBefore = null) }
        return conflicted
    }

    private fun PrivacyPolicyUiState.showing(fresh: PrivacyPolicyDocument) =
        copy(policy = fresh, familyName = fresh.familyName ?: familyName)

    /** A draft that says what the policy already says is no draft. */
    private fun settleDraft() {
        val current = _state.value
        if (current.draft != null && current.draft.text == current.policy?.policy) setDraft(null)
    }

    private fun setDraft(draft: PrivacyPolicyDraft?) {
        val familyId = _state.value.familyId ?: return
        _state.update { it.copy(draft = draft) }
        address?.let { drafts[it, familyId] = draft }
        // Outlives the process while Android keeps this screen in the background.
        savedStateHandle[DRAFT_TEXT] = draft?.text
        savedStateHandle[DRAFT_BASE] = draft?.baseRevision
    }

    private fun restoredDraft(familyId: String): PrivacyPolicyDraft? {
        val text = savedStateHandle.get<String>(DRAFT_TEXT) ?: return null
        val base = savedStateHandle.get<String>(DRAFT_BASE) ?: return null
        return PrivacyPolicyDraft(text, base).also { draft -> address?.let { drafts[it, familyId] = draft } }
    }

    private fun clearSavedDraft() {
        savedStateHandle.remove<String>(DRAFT_TEXT)
        savedStateHandle.remove<String>(DRAFT_BASE)
    }

    private companion object {
        const val FAMILY_ID = "familyId"
        const val NAME = "name"
        const val DRAFT_TEXT = "draftText"
        const val DRAFT_BASE = "draftBase"
    }
}

/** The policy route was opened without a family id, so there is nothing to ask the gateway for. */
class MissingPolicyFamilyException : IllegalArgumentException("This link names no policy.")

/** The policy changed before a write, and the newer text could not be read. */
internal class PolicyChangedException : Exception("The policy changed elsewhere.")

/** The outcome of [work], letting a cancelled coroutine end. */
internal suspend fun <T> attempt(work: suspend () -> T): Result<T> = try {
    Result.success(work())
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (error: Exception) {
    Result.failure(error)
}
