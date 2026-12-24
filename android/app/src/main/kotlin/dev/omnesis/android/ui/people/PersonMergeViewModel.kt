// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.CreateMergeRuleBody
import dev.omnesis.android.transport.dto.MergeRule
import dev.omnesis.android.transport.dto.MergeRuleSide
import dev.omnesis.android.transport.dto.PersonAlias
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.transport.dto.PersonSummary
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

internal interface PersonMergeGateway {
    suspend fun person(id: String): PersonDetail
    suspend fun rules(personId: String): List<MergeRule>
    suspend fun search(query: String): List<PersonSummary>
    suspend fun create(body: CreateMergeRuleBody)
    suspend fun deleteRule(id: String)
}

private class SessionPersonMergeGateway(private val session: SessionManager) : PersonMergeGateway {
    private val search get() = session.requireSession().search

    override suspend fun person(id: String) = search.person(id)

    override suspend fun rules(personId: String): List<MergeRule> {
        val rules = mutableListOf<MergeRule>()
        var cursor: String? = null
        repeat(MAX_RULE_PAGES) {
            val page = search.personMergeRules(personId, cursor = cursor)
            rules += page.rules
            cursor = page.pageInfo?.nextCursor ?: return rules
        }
        return rules
    }

    override suspend fun search(query: String) = search.peoplePage(query, limit = 20).items
    override suspend fun create(body: CreateMergeRuleBody) = search.createMergeRule(body)
    override suspend fun deleteRule(id: String) = search.deleteMergeRule(id)

    private companion object {
        const val MAX_RULE_PAGES = 5
    }
}

/** What choosing the other person of a merge has reached. */
data class MergePickerState(
    val query: String = "",
    val results: List<PersonSummary> = emptyList(),
    val searching: Boolean = false,
    val selected: PersonSummary? = null,
    /** [selected] with its aliases, once they have loaded. */
    val target: PersonDetail? = null,
    /** Whether [target] survives the merge rather than the person whose page this is. */
    val keepTarget: Boolean = false,
    val reason: String = "",
    val creating: Boolean = false,
    val error: Throwable? = null,
)

data class PersonMergeState(
    /** Active rules that touch this person. Empty until loaded, and where the gateway cannot list them. */
    val rules: List<MergeRule> = emptyList(),
    val picker: MergePickerState? = null,
    val progress: Progress? = null,
    val notice: Notice? = null,
    /** Goes up each time the people graph changed under this page, which then reloads. */
    val revision: Int = 0,
) {
    enum class Progress { APPLYING, UPDATING }

    sealed interface Notice {
        /** The gateway recorded the merge and has not joined the identities yet. */
        data object StillApplying : Notice
        data class DeleteFailed(val error: Throwable) : Notice
    }
}

/**
 * The alias a merge rule is keyed on for a person: the strongest identifier they have. A
 * person with none falls back to the canonical name, which matches more loosely.
 */
internal fun bestMergeAlias(person: PersonDetail): MergeRuleSide? =
    MERGE_ALIAS_ORDER.firstNotNullOfOrNull { type ->
        person.aliases.firstOrNull { it.aliasType == type && it.alias.isNotBlank() }
    }?.toSide() ?: person.canonicalName.takeIf { it.isNotBlank() }?.let { MergeRuleSide("name", it) }

private val MERGE_ALIAS_ORDER = listOf("email", "phone", "lid", "name")

private fun PersonAlias.toSide() = MergeRuleSide(aliasType, alias)

/** Whether [side] is the canonical name standing in for a person who has no alias of their own. */
internal fun isFallbackAlias(person: PersonDetail, side: MergeRuleSide): Boolean =
    side.aliasType == "name" && person.aliases.none { it.aliasType in MERGE_ALIAS_ORDER && it.alias.isNotBlank() }

/** Merging this person with another, and removing the rules that merged them. */
@HiltViewModel
class PersonMergeViewModel internal constructor(
    private val gateway: PersonMergeGateway,
    private val personId: String,
) : ViewModel() {
    @Inject constructor(session: SessionManager, savedStateHandle: SavedStateHandle) :
        this(SessionPersonMergeGateway(session), checkNotNull(savedStateHandle["id"]) { "missing person id" })

    private val mutableState = MutableStateFlow(PersonMergeState())
    val state = mutableState.asStateFlow()
    private var searchJob: Job? = null
    private var resolveJob: Job? = null

    init { loadRules() }

    fun loadRules() {
        viewModelScope.launch {
            val rules = attempt { gateway.rules(personId) }.getOrNull() ?: return@launch
            mutableState.update { it.copy(rules = rules) }
        }
    }

    fun openPicker() = mutableState.update { it.copy(picker = MergePickerState(), notice = null) }

    fun closePicker() {
        if (state.value.picker?.creating == true) return
        searchJob?.cancel()
        resolveJob?.cancel()
        mutableState.update { it.copy(picker = null) }
    }

    fun dismissNotice() = mutableState.update { it.copy(notice = null) }

    fun onPickerQuery(query: String) {
        resolveJob?.cancel()
        searchJob?.cancel()
        updatePicker {
            it.copy(
                query = query, selected = null, target = null, error = null,
                searching = query.isNotBlank(),
                results = if (query.isBlank()) emptyList() else it.results,
            )
        }
        if (query.isBlank()) return
        searchJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            attempt { gateway.search(query.trim()) }.fold(
                onSuccess = { found ->
                    updatePicker { it.copy(searching = false, results = found.filterNot { p -> p.id == personId }) }
                },
                onFailure = { error -> updatePicker { it.copy(searching = false, results = emptyList(), error = error) } },
            )
        }
    }

    fun select(person: PersonSummary) {
        searchJob?.cancel()
        resolveJob?.cancel()
        updatePicker { it.copy(selected = person, target = null, keepTarget = false, searching = false, error = null) }
        resolveJob = viewModelScope.launch {
            attempt { gateway.person(person.id) }.fold(
                onSuccess = { detail -> updatePicker { it.copy(target = detail) } },
                onFailure = { error -> updatePicker { it.copy(selected = null, error = error) } },
            )
        }
    }

    /** Back from the chosen person to the search results. */
    fun clearSelection() {
        resolveJob?.cancel()
        updatePicker { if (it.creating) it else it.copy(selected = null, target = null, error = null) }
    }

    fun setKeepTarget(keep: Boolean) = updatePicker { it.copy(keepTarget = keep) }

    fun setReason(reason: String) = updatePicker { it.copy(reason = reason) }

    /** Record the rule between [person], whose page this is, and the chosen target, then wait for it to show. */
    fun create(person: PersonDetail) {
        val picker = state.value.picker ?: return
        val target = picker.target ?: return
        if (picker.creating) return
        val sideA = bestMergeAlias(person) ?: return
        val sideB = bestMergeAlias(target) ?: return
        updatePicker { it.copy(creating = true, error = null) }
        viewModelScope.launch {
            val body = CreateMergeRuleBody(
                sideA = sideA,
                sideB = sideB,
                winnerSide = if (picker.keepTarget) "b" else "a",
                reason = picker.reason.trim().ifBlank { null },
            )
            attempt { gateway.create(body) }.onFailure { error ->
                updatePicker { it.copy(creating = false, error = error) }
                return@launch
            }
            mutableState.update { it.copy(picker = null, progress = PersonMergeState.Progress.APPLYING) }
            val applied = poll(CREATE_POLLS) {
                gateway.person(personId).mergedInto != null || gateway.person(target.id).mergedInto != null
            }
            finish(if (applied) null else PersonMergeState.Notice.StillApplying)
        }
    }

    /** Remove one rule touching [person], then wait for the identities it joined to split. */
    fun deleteRule(ruleId: String, person: PersonDetail) {
        if (state.value.progress != null) return
        mutableState.update { it.copy(progress = PersonMergeState.Progress.UPDATING, notice = null) }
        viewModelScope.launch {
            attempt { gateway.deleteRule(ruleId) }.onFailure { error ->
                mutableState.update { it.copy(progress = null, notice = PersonMergeState.Notice.DeleteFailed(error)) }
                return@launch
            }
            val before = mergeSignature(person)
            if (before.isNotEmpty()) poll(DELETE_POLLS) { mergeSignature(gateway.person(personId)) != before }
            finish(null)
        }
    }

    private suspend fun finish(notice: PersonMergeState.Notice?) {
        val rules = attempt { gateway.rules(personId) }.getOrNull()
        mutableState.update {
            it.copy(
                rules = rules ?: it.rules,
                progress = null,
                notice = notice,
                revision = it.revision + 1,
            )
        }
    }

    /** Asks [done] once a second. A failed ask counts as "not yet": the change itself is already recorded. */
    private suspend fun poll(times: Int, done: suspend () -> Boolean): Boolean {
        repeat(times) {
            delay(POLL_INTERVAL_MS)
            if (attempt { done() }.getOrDefault(false)) return true
        }
        return false
    }

    private fun updatePicker(change: (MergePickerState) -> MergePickerState) =
        mutableState.update { it.copy(picker = it.picker?.let(change)) }

    private suspend fun <T> attempt(block: suspend () -> T): Result<T> = try {
        Result.success(block())
    } catch (cancel: CancellationException) {
        throw cancel
    } catch (error: Exception) {
        Result.failure(error)
    }

    private companion object {
        const val SEARCH_DEBOUNCE_MS = 250L
        const val POLL_INTERVAL_MS = 1_000L
        const val CREATE_POLLS = 15
        const val DELETE_POLLS = 8
    }
}

/** The merges a person is currently part of; empty when none are. */
private fun mergeSignature(person: PersonDetail): List<String> =
    listOfNotNull(person.mergedInto?.let { "into:$it" }) + person.mergedFrom.orEmpty().map { it.id }.sorted()
