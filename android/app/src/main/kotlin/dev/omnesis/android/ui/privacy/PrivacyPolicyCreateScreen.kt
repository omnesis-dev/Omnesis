// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PrivacyPolicyDocument
import dev.omnesis.android.transport.dto.PrivacyPolicyTemplate
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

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
    PolicyScaffold(
        title = stringResource(R.string.policy_new),
        onBack = onClose,
        actions = {
            PolicyBarAction(
                stringResource(R.string.policy_create),
                enabled = state.canCreate,
                busy = state.busy,
                onClick = onCreate,
            )
        },
    ) { padding ->
        Column(
            Modifier
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            state.failure?.let { PrivacyBanner(it.text(), PrivacyBannerKind.ERROR) }
            OutlinedTextField(
                value = state.name,
                onValueChange = onName,
                label = { Text(stringResource(R.string.policy_name)) },
                singleLine = true,
                enabled = !state.busy,
                modifier = Modifier.fillMaxWidth().testTag("policy.name"),
            )
            PrivacySectionHeading(stringResource(R.string.policy_starting_template))
            val templates = state.templates
            when {
                templates != null -> Column(Modifier.selectableGroup()) {
                    templates.forEachIndexed { index, template ->
                        if (index > 0) HorizontalDivider(color = OmTheme.colors.borderLight)
                        TemplateChoice(template, template.id == state.templateId, !state.busy) { onChoose(template.id) }
                    }
                }
                state.templatesFailed -> Column {
                    PolicyParagraph(stringResource(R.string.policy_templates_error))
                    PolicyAction(stringResource(R.string.access_action_try_again), onClick = onRetryTemplates)
                }
                else -> LoadingRows(style = LoadingStyle.List, label = stringResource(R.string.policy_templates_loading))
            }
            PolicyHint(stringResource(R.string.policy_create_note))
        }
    }
}

@Composable
private fun TemplateChoice(template: PrivacyPolicyTemplate, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .padding(vertical = OmSpacing.md),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        RadioButton(
            selected = selected,
            onClick = null,
            colors = RadioButtonDefaults.colors(selectedColor = c.accent, unselectedColor = c.textMuted),
        )
        Column(Modifier.weight(1f)) {
            Text(
                template.name,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                color = c.textPrimary,
            )
            if (template.description.isNotBlank()) {
                Text(template.description, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            }
        }
    }
}
