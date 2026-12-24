// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.BackendConfig
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.ProviderPreset
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheetBody
import dev.omnesis.android.ui.common.SheetConfirm
import dev.omnesis.android.ui.common.ValueRow

/**
 * Adds a model server. First who runs it: a provider the gateway knows, Codex, or any other server. A known provider
 * fills in its own name and addresses, and one key serves its OpenAI-compatible API and its decision API, whichever
 * it has. A provider that is built into the gateway needs no adding.
 *
 * `previewPreset` opens the form of a provider.
 */
@Composable
fun AddBackendForm(
    presets: List<ProviderPreset> = emptyList(),
    codex: CodexBackendStatus? = null,
    onAdd: (String, BackendConfig) -> Unit = { _, _ -> },
    onConfigureCodex: () -> Unit = {},
    onCancel: () -> Unit = {},
    previewPreset: ProviderPreset? = null,
) {
    var chosen by remember { mutableStateOf<BackendChoice?>(previewPreset?.let(BackendChoice::Known)) }
    val choice = chosen
    if (choice == null) {
        ChooseProvider(
            presets = presets.filter { it.builtIn == null },
            codex = codex,
            onChoose = { chosen = it },
            onChooseCodex = onConfigureCodex,
            onCancel = onCancel,
        )
    } else {
        BackHandler { chosen = null }
        BackendForm(choice.preset, onAdd, onBack = { chosen = null })
    }
}

/** Who runs the server that is being added. */
private sealed interface BackendChoice {
    val preset: ProviderPreset?

    data class Known(override val preset: ProviderPreset) : BackendChoice
    data object Custom : BackendChoice {
        override val preset: ProviderPreset? = null
    }
}

@Composable
private fun ChooseProvider(
    presets: List<ProviderPreset>,
    codex: CodexBackendStatus?,
    onChoose: (BackendChoice) -> Unit,
    onChooseCodex: () -> Unit,
    onCancel: () -> Unit,
) = GroupedSheetBody(
    title = stringResource(R.string.backends_add),
    cancelTitle = stringResource(R.string.settings_cancel),
    onCancel = onCancel,
    detail = stringResource(R.string.backends_add_about),
) {
    GroupedSection(header = stringResource(R.string.backends_choose_provider)) {
        presets.forEach { preset ->
            GroupedRow(
                preset.name,
                // Every one of them has an OpenAI-compatible API unless it says otherwise.
                caption = ModelManagement.servesLabel(preset).takeIf { preset.decision != null || preset.transcription != null },
                titleMark = shieldMark(preset.isConfidential),
                leading = { RowBrand(preset.id) },
                opensPage = true,
                onClick = { onChoose(BackendChoice.Known(preset)) },
            )
        }
        codex?.let {
            GroupedRow(
                "Codex",
                caption = stringResource(if (it.configured) R.string.backends_codex_manage else R.string.backends_codex_log_in_with),
                leading = { RowBrand("codex") },
                opensPage = true,
                onClick = onChooseCodex,
            )
        }
        GroupedRow(
            stringResource(R.string.backends_custom),
            caption = stringResource(R.string.backends_custom_about),
            leading = { RowBrand("http") },
            opensPage = true,
            onClick = { onChoose(BackendChoice.Custom) },
        )
    }
}

@Composable
private fun BackendForm(preset: ProviderPreset?, onAdd: (String, BackendConfig) -> Unit, onBack: () -> Unit) {
    val wire = preset?.decision
    var name by remember { mutableStateOf(preset?.id.orEmpty()) }
    var url by remember { mutableStateOf(preset?.defaultUrl.orEmpty()) }
    var apiKey by remember { mutableStateOf("") }
    var apiPathPrefix by remember { mutableStateOf(preset?.apiPathPrefix.orEmpty()) }
    var decisionUrl by remember { mutableStateOf(wire?.takeIf { it.urlParams.isEmpty() }?.url.orEmpty()) }
    var urlParams by remember { mutableStateOf(emptyMap<String, String>()) }

    val askOpenAi = preset == null || preset.hasOpenAiApi
    val paramsWire = wire?.takeIf { it.urlParams.isNotEmpty() }
    val askDecisionUrl = wire != null && paramsWire == null && preset.isLocal
    val filledDecision = when {
        wire == null -> null
        paramsWire != null -> (DecisionSetup.fillUrl(paramsWire, urlParams) as? DecisionSetup.FilledUrl.Ok)?.url
        else -> decisionUrl.trim().ifEmpty { null }
    }
    val nameError = if (name.isEmpty()) null else ModelManagement.validateBackendName(name)
    val canAdd = name.trim().isNotEmpty() && nameError == null &&
        (!askOpenAi || url.trim().isNotEmpty()) && (wire == null || filledDecision != null)
    val keyOptional = preset == null || preset.isLocal

    GroupedSheetBody(
        title = preset?.name ?: stringResource(R.string.backends_custom),
        cancelTitle = stringResource(R.string.gateway_settings_back),
        onCancel = onBack,
        detail = stringResource(
            when {
                preset == null -> R.string.backends_form_custom
                wire != null && preset.hasOpenAiApi -> R.string.backends_form_both
                wire != null -> R.string.backends_form_decision
                else -> R.string.backends_form_key
            },
        ),
        confirm = SheetConfirm(stringResource(R.string.backends_add), enabled = canAdd) {
            onAdd(
                name.trim(),
                ModelManagement.newBackendConfig(
                    preset = preset,
                    url = url.takeIf { askOpenAi },
                    apiPathPrefix = apiPathPrefix.takeIf { askOpenAi },
                    decisionUrl = filledDecision,
                    apiKey = apiKey,
                ),
            )
        },
    ) {
        GroupedSection {
            val nameLabel = stringResource(R.string.gateway_settings_name)
            if (preset == null) {
                FormField(nameLabel, name, "my-vllm", problem = nameError) { name = it }
            } else {
                ValueRow(nameLabel, name)
            }
            if (askOpenAi) {
                FormField(stringResource(R.string.backends_base_url), url, "https://api.example.com/v1", keyboardType = KeyboardType.Uri) { url = it }
            }
            paramsWire?.urlParams?.forEach { param ->
                FormField(param.label, urlParams[param.key].orEmpty(), param.placeholder) { urlParams = urlParams + (param.key to it) }
            }
            if (askDecisionUrl) {
                FormField(
                    stringResource(R.string.backends_decision_url),
                    decisionUrl,
                    wire?.url.orEmpty(),
                    hint = stringResource(R.string.backends_decision_url_hint),
                    keyboardType = KeyboardType.Uri,
                ) { decisionUrl = it }
            }
            FormField(
                stringResource(if (keyOptional) R.string.backends_api_key_optional else R.string.backends_api_key),
                apiKey,
                placeholder = stringResource(R.string.backends_key_not_set),
                secret = true,
                hint = if (keyOptional) stringResource(R.string.backends_api_key_hint) else null,
            ) { apiKey = it }
            if (askOpenAi) {
                FormField(stringResource(R.string.backends_path_prefix), apiPathPrefix, "/v1") { apiPathPrefix = it }
            }
        }
    }
}
