// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.activity.compose.BackHandler
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplate
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PrivacyPolicyCreateUiState(
    val name: String = "",
    /** Null until they are read, or when they could not be. */
    val templates: List<PrivacyPolicyTemplate>? = null,
    val templatesFailed: Boolean = false,
    val templateId: String? = null,
    val busy: Boolean = false,
    val failure: PolicyMessage? = null,
    val created: PrivacyPolicyDocument? = null,
) {
    val canCreate: Boolean get() = !busy && templateId != null && PrivacyPolicyLimits.acceptsName(name)
}

@HiltViewModel
class PrivacyPolicyCreateViewModel @Inject constructor(private val gateway: PrivacyPolicyGateway) : ViewModel() {
    private val _state = MutableStateFlow(PrivacyPolicyCreateUiState())
    val state = _state.asStateFlow()

    init {
        loadTemplates()
    }

    /** Empties the form once it is done with, keeping the templates already read. */
    fun reset() = _state.update {
        PrivacyPolicyCreateUiState(
            templates = it.templates,
            templatesFailed = it.templatesFailed,
            templateId = it.templates?.let(::startingTemplate),
        )
    }

    fun loadTemplates() {
        _state.update { it.copy(templatesFailed = false) }
        viewModelScope.launch {
            val read = attempt { gateway.templates() }
            _state.update { state ->
                read.fold(
                    onSuccess = { state.copy(templates = it, templateId = state.templateId ?: startingTemplate(it)) },
                    onFailure = { state.copy(templatesFailed = true) },
                )
            }
        }
    }

    fun name(value: String) = _state.update { it.copy(name = value, failure = null) }

    fun choose(templateId: String) = _state.update { it.copy(templateId = templateId) }

    fun create() {
        val current = _state.value
        val templateId = current.templateId ?: return
        if (!current.canCreate) return
        _state.update { it.copy(busy = true, failure = null) }
        viewModelScope.launch {
            val result = attempt { gateway.create(current.name.trim(), templateId) }
            _state.update { state ->
                result.fold(
                    onSuccess = { state.copy(busy = false, created = it) },
                    onFailure = { state.copy(busy = false, failure = privacyPolicyFailure(it)) },
                )
            }
        }
    }

    private fun startingTemplate(templates: List<PrivacyPolicyTemplate>): String? =
        (templates.firstOrNull { it.isDefault } ?: templates.firstOrNull())?.id
}

/** Names a new policy and picks the gateway text it starts from. */
@Composable
internal fun PrivacyPolicyCreateScreen(
    onClose: () -> Unit,
    onCreated: (PrivacyPolicyDocument, name: String) -> Unit,
    vm: PrivacyPolicyCreateViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.created) {
        state.created?.let {
            vm.reset()
            onCreated(it, state.name.trim())
        }
    }
    // A policy being made cannot be called back, so leaving waits for the answer.
    val close = {
        if (!state.busy) {
            vm.reset()
            onClose()
        }
    }
    BackHandler(onBack = close)
    PrivacyPolicyCreateContent(
        state = state,
        onClose = close,
        onName = vm::name,
        onChoose = vm::choose,
        onRetryTemplates = vm::loadTemplates,
        onCreate = vm::create,
    )
}

@Composable
internal fun PrivacyPolicyCreateContent(
    state: PrivacyPolicyCreateUiState,
    onClose: () -> Unit,
    onName: (String) -> Unit = {},
    onChoose: (String) -> Unit = {},
    onRetryTemplates: () -> Unit = {},
    onCreate: () -> Unit = {},
) {
    GatewaySettingsPage(
        stringResource(R.string.policy_new),
        onClose,
        actions = { PolicyBarAction(stringResource(R.string.policy_create), enabled = state.canCreate, busy = state.busy, onClick = onCreate) },
    ) {
        GroupedSection(stringResource(R.string.policy_name)) {
            GroupedContent {
                GroupedTextField(
                    stringResource(R.string.policy_name), state.name, onName, Modifier.testTag("policy.name"),
                    enabled = !state.busy, showsLabel = false, prose = true, problem = state.failure?.text(),
                )
                state.failure?.let {
                    Text(it.text(), style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                }
            }
        }
        GroupedSection(stringResource(R.string.policy_starting_text), stringResource(R.string.policy_create_note)) {
            val templates = state.templates
            when {
                templates != null -> templates.forEach { template ->
                    PickRow(template.name, template.id == state.templateId, !state.busy, template.description.ifBlank { null }) { onChoose(template.id) }
                }
                state.templatesFailed -> {
                    NoteRow(stringResource(R.string.policy_starting_failed), Tone.DANGER)
                    ActionRow(stringResource(R.string.access_action_try_again), onClick = onRetryTemplates)
                }
                else -> WaitingRow(stringResource(R.string.policy_templates_loading))
            }
        }
    }
}
