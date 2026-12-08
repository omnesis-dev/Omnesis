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
import dev.omnesis.android.transport.dto.SourceSettingsView
import dev.omnesis.android.transport.gatewayRefusalMessage
import dev.omnesis.android.transport.nextSettingDraft
import dev.omnesis.android.transport.saveSourceSettings
import dev.omnesis.android.transport.withDraft
import dev.omnesis.android.ui.common.Loadable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** A message under the settings: what a save did, or why it did not. */
data class SettingsBanner(val text: String, val error: Boolean)

/** The settings screen of one source: the gateway's view, the unsaved edits, and a save in flight. */
data class SourceSettingsUi(
    val label: String,
    val view: SourceSettingsView,
    val drafts: SettingDrafts = emptyMap(),
    val showAdvanced: Boolean = false,
    val saving: Boolean = false,
    val banner: SettingsBanner? = null,
)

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
                s.admin.sourceSettings(sourceId)
            }.fold(
                onSuccess = { _state.value = Loadable.Content(SourceSettingsUi(catalog.label(sourceId), it)) },
                onFailure = { _state.value = Loadable.Error(it) },
            )
        }
    }

    /** The input of [name] in [scope] now shows [input]. */
    fun edit(scope: String, name: String, input: SettingDraft) = updateContent { ui ->
        val field = ui.view.fields.firstOrNull { it.name == name } ?: return@updateContent ui
        val values = if (scope == SHARED_SETTINGS_SCOPE) ui.view.shared
        else ui.view.members.firstOrNull { it.deviceId == scope }?.values.orEmpty()
        val next = nextSettingDraft(field, values[name], ui.drafts[scope]?.get(name), input)
        ui.copy(drafts = ui.drafts.withDraft(scope, name, next), banner = null)
    }

    /** Set or drop the draft of [name] in [scope] directly: "Use inherited value" and "Undo". */
    fun setDraft(scope: String, name: String, draft: SettingDraft?) = updateContent { ui ->
        ui.copy(drafts = ui.drafts.withDraft(scope, name, draft), banner = null)
    }

    fun discard() = updateContent { it.copy(drafts = emptyMap(), banner = null) }

    fun toggleAdvanced() = updateContent { it.copy(showAdvanced = !it.showAdvanced) }

    fun save(resync: Boolean) {
        val ui = (_state.value as? Loadable.Content)?.value ?: return
        if (ui.saving) return
        updateContent { it.copy(saving = true, banner = null) }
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
                        banner = SettingsBanner(savedMessage(outcome), error = false),
                    )
                }
                is SettingsSaveOutcome.Changed -> reloadAfterConflict(outcome.remaining)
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
        fun savedMessage(outcome: SettingsSaveOutcome.Saved): String {
            if (outcome.resyncStarted) return SourceSettingsCopy.SAVED_RESYNC_STARTED
            if (outcome.resyncSuggested.isEmpty()) return SourceSettingsCopy.SAVED
            val labels = outcome.settings.fields.associate { it.name to it.label }
            return SourceSettingsCopy.savedResyncSuggested(outcome.resyncSuggested.map { labels[it] ?: it })
        }

        fun failureMessage(error: Throwable): String =
            gatewayRefusalMessage(error)
                ?: (error as? GatewayException.Forbidden)?.body
                ?: (error as? GatewayException.ServerError)?.body?.takeIf { it.isNotBlank() && !it.trimStart().startsWith("<") }
                ?: error.message
                ?: "Could not save the settings."
    }
}
