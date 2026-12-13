// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.SHARED_SETTINGS_SCOPE
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.SettingDrafts
import dev.omnesis.android.transport.SettingsSaveOutcome
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.dto.SourceSettingsView
import dev.omnesis.android.transport.gatewayRefusalMessage
import dev.omnesis.android.transport.nextSettingDraft
import dev.omnesis.android.transport.saveSourceSettings
import dev.omnesis.android.transport.settingDraftProblems
import dev.omnesis.android.transport.withDraft
import dev.omnesis.android.ui.common.Loadable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * A message under the settings: what a save did, or why it did not. [notice] says, neutrally,
 * why a resync asked for alongside a successful save did not start now.
 */
data class SettingsBanner(val text: String, val error: Boolean, val notice: String? = null)

/**
 * The settings screen of one source: the gateway's view, the unsaved edits, and a save in flight.
 * [canResync] is false for a source that cannot be read again (its data is only pushed to the
 * gateway); [refused] holds the gateway's reasons for refusing values, by scope then setting name.
 */
data class SourceSettingsUi(
    val label: String,
    val view: SourceSettingsView,
    val drafts: SettingDrafts = emptyMap(),
    val showAdvanced: Boolean = false,
    val saving: Boolean = false,
    val banner: SettingsBanner? = null,
    val canResync: Boolean = true,
    val refused: Map<String, Map<String, String>> = emptyMap(),
) {
    /** Whether a drafted value fails the editor's own checks, which holds Save back. */
    val invalid: Boolean
        get() = settingDraftProblems(view, drafts).isNotEmpty()

    /** What is wrong with each drafted value: the editor's own checks, else the gateway's reason. */
    val problems: Map<String, Map<String, String>>
        get() {
            val own = settingDraftProblems(view, drafts)
            return (refused.keys + own.keys).associateWith { scope -> refused[scope].orEmpty() + own[scope].orEmpty() }
                .filterValues { it.isNotEmpty() }
        }
}

/**
 * Reads one source's settings (`GET /admin/sources/:id/settings`) and saves the edits, one
 * `PATCH` per scope, through [saveSourceSettings]. Never resyncs unless asked to.
 */
@HiltViewModel
class SourceSettingsViewModel @Inject constructor(
    private val session: SessionManager,
    private val catalog: SourceCatalog,
    savedStateHandle: SavedStateHandle,
) : ViewModel() {

    val sourceId: String = checkNotNull(savedStateHandle["id"]) { "missing source id" }

    private val _state = MutableStateFlow<Loadable<SourceSettingsUi>>(Loadable.Loading)
    val state = _state.asStateFlow()

    init {
        load()
    }

    fun load() {
        _state.value = Loadable.Loading
        viewModelScope.launch {
            runCatching {
                val s = session.requireSession()
                runCatching { catalog.load(s.admin) }
                // A listing that cannot be read leaves Save and resync offered; the gateway refuses
                // a resync the source cannot take and the save says so.
                val record = runCatching { s.admin.sources().firstOrNull { it.id == sourceId } }.getOrNull()
                s.admin.sourceSettings(sourceId) to canResyncSource(record)
            }.fold(
                onSuccess = { (view, canResync) ->
                    _state.value = Loadable.Content(SourceSettingsUi(catalog.label(sourceId), view, canResync = canResync))
                },
                onFailure = { _state.value = Loadable.Error(it) },
            )
        }
    }

    /** The input of [name] in [scope] now shows [input]. */
    fun edit(scope: String, name: String, input: SettingDraft) = updateContent { ui ->
        val field = ui.view.fields.firstOrNull { it.name == name } ?: return@updateContent ui
        val values = if (scope == SHARED_SETTINGS_SCOPE) ui.view.shared
        else ui.view.members.firstOrNull { it.deviceId == scope }?.values.orEmpty()
        val next = nextSettingDraft(field, values[name], scope, ui.drafts[scope]?.get(name), input)
        ui.copy(drafts = ui.drafts.withDraft(scope, name, next), banner = null, refused = ui.refused.without(scope, name))
    }

    /** Set or drop the draft of [name] in [scope] directly: "Use inherited value" and "Undo". */
    fun setDraft(scope: String, name: String, draft: SettingDraft?) = updateContent { ui ->
        ui.copy(drafts = ui.drafts.withDraft(scope, name, draft), banner = null, refused = ui.refused.without(scope, name))
    }

    fun discard() = updateContent { it.copy(drafts = emptyMap(), banner = null, refused = emptyMap()) }

    fun toggleAdvanced() = updateContent { it.copy(showAdvanced = !it.showAdvanced) }

    fun save(resync: Boolean) {
        val ui = (_state.value as? Loadable.Content)?.value ?: return
        if (ui.saving || ui.invalid) return
        updateContent { it.copy(saving = true, banner = null, refused = emptyMap()) }
        viewModelScope.launch {
            val outcome = runCatching {
                val admin = session.requireSession().admin
                saveSourceSettings(ui.view, ui.drafts, resync) { admin.patchSourceSettings(sourceId, it) }
            }.getOrElse { SettingsSaveOutcome.Failed(ui.view, ui.drafts, it) }
            when (outcome) {
                is SettingsSaveOutcome.Saved -> updateContent {
                    it.copy(
                        view = outcome.settings,
                        drafts = emptyMap(),
                        saving = false,
                        banner = SettingsBanner(savedMessage(outcome, resync), error = false, notice = resyncNotice(outcome)),
                    )
                }
                is SettingsSaveOutcome.Changed -> reloadAfterConflict(outcome.remaining)
                is SettingsSaveOutcome.Invalid -> updateContent {
                    it.copy(
                        view = outcome.settings,
                        drafts = outcome.remaining,
                        saving = false,
                        refused = mapOf(outcome.scope to outcome.problems),
                    )
                }
                is SettingsSaveOutcome.Failed -> updateContent {
                    it.copy(
                        view = outcome.settings,
                        drafts = outcome.remaining,
                        saving = false,
                        banner = SettingsBanner(failureMessage(outcome.error), error = true),
                    )
                }
            }
        }
    }

    /** The stored settings moved on: show the current values, keep the edits, and say so. */
    private suspend fun reloadAfterConflict(remaining: SettingDrafts) {
        val fresh = runCatching { session.requireSession().admin.sourceSettings(sourceId) }
        updateContent {
            it.copy(
                view = fresh.getOrDefault(it.view),
                drafts = remaining,
                saving = false,
                banner = SettingsBanner(SourceSettingsCopy.CHANGED_ELSEWHERE, error = true),
            )
        }
    }

    private fun updateContent(transform: (SourceSettingsUi) -> SourceSettingsUi) {
        _state.update { current -> if (current is Loadable.Content) Loadable.Content(transform(current.value)) else current }
    }

    private companion object {
        /** What a finished save says. With a resync asked for, only whether it started. */
        fun savedMessage(outcome: SettingsSaveOutcome.Saved, resync: Boolean): String {
            if (outcome.resyncStarted) return SourceSettingsCopy.SAVED_RESYNC_STARTED
            if (resync || outcome.resyncSuggested.isEmpty()) return SourceSettingsCopy.SAVED
            val labels = outcome.settings.fields.associate { it.name to it.label }
            return SourceSettingsCopy.savedResyncSuggested(outcome.resyncSuggested.map { labels[it] ?: it })
        }

        fun resyncNotice(outcome: SettingsSaveOutcome.Saved): String? =
            outcome.resyncRefused?.let(SourceSettingsCopy::resyncRefused)
                ?: SourceSettingsCopy.RESYNC_PENDING.takeIf { outcome.resyncPending }

        fun failureMessage(error: Throwable): String =
            gatewayRefusalMessage(error)
                ?: (error as? GatewayException.Forbidden)?.body
                ?: (error as? GatewayException.ServerError)?.body?.takeIf { it.isNotBlank() && !it.trimStart().startsWith("<") }
                ?: error.message
                ?: "Could not save the settings."
    }
}

private fun Map<String, Map<String, String>>.without(scope: String, name: String): Map<String, Map<String, String>> {
    val entries = this[scope] ?: return this
    val rest = entries - name
    return if (rest.isEmpty()) this - scope else this + (scope to rest)
}

/**
 * Whether Save and resync can be offered for the source [record] lists: one whose listing offers
 * no resync at all cannot be read again. Without a listing, or from a gateway that predates
 * resync modes, it is offered.
 */
internal fun canResyncSource(record: SourceRecord?): Boolean = record?.resyncModes?.isEmpty() != true
