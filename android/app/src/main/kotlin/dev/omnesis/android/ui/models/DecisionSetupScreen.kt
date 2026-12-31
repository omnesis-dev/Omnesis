// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.activity.compose.BackHandler
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ProviderDecisionPreset
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheetBody
import dev.omnesis.android.ui.common.GroupedSheetPage
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.common.SheetConfirm
import dev.omnesis.android.ui.models.DecisionSetup.Provider
import dev.omnesis.android.ui.models.DecisionSetup.SaveRequest
import dev.omnesis.android.ui.models.DecisionSetup.VerifyState
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow

/** The Decision model setup's steps, one decision each. */
enum class DecisionStep { Home, Providers, Form, Consent }

/** The form's typed values; seeded for screenshots. */
data class DecisionFormValues(
    val name: String = "",
    val url: String = "",
    val apiKey: String = "",
    val model: String = "",
    val urlParams: Map<String, String> = emptyMap(),
)

/** The setup's callbacks, bundled so the Models screen passes them through in one value. */
data class DecisionActions(
    val onOpened: () -> Unit = {},
    val onSave: (SaveRequest, onSaved: () -> Unit) -> Unit = { _, _ -> },
    val onVerify: (String) -> Unit = {},
    val onProbe: (ProbeTarget) -> Unit = {},
    val onRemove: (DecisionSetup.Removal, onRemoved: () -> Unit) -> Unit = { _, _ -> },
    val onClear: () -> Unit = {},
)

/**
 * The Decision model's setup, one step at a time: the assigned model with
 * its test decision; the provider picker (the operator's
 * backends, TypeSafe built in, providers to add); the provider's form; and,
 * for an endpoint off the gateway host, the cloud-inference question. Save is
 * one config patch, followed by a test decision whose reason is shown as the
 * gateway words it.
 *
 * `previewStep` / `previewProvider` / `previewForm` seed the step on screen
 * so each renders deterministically in screenshots.
 */
@Composable
fun DecisionSetupContent(
    cap: CapabilityMeta,
    overview: ModelsOverview,
    ui: DecisionUiState,
    actions: DecisionActions = DecisionActions(),
    /** Its model was just chosen and is still loading. */
    starting: Boolean = false,
    previewStep: DecisionStep? = null,
    previewProvider: Provider? = null,
    previewForm: DecisionFormValues? = null,
    previewConsent: SaveRequest? = null,
) {
    val configured = ModelManagement.isConfigured(DecisionSetup.assignment(overview))
    var step by remember { mutableStateOf(previewStep ?: if (configured) DecisionStep.Home else DecisionStep.Providers) }
    var provider by remember { mutableStateOf(previewProvider) }
    var form by remember { mutableStateOf(previewForm ?: DecisionFormValues()) }
    var pending by remember { mutableStateOf(previewConsent) }

    fun choose(choice: Provider) {
        provider = choice
        form = DecisionFormValues(
            name = when (choice) {
                is Provider.Existing -> choice.key
                is Provider.Enable -> choice.key
                else -> DecisionSetup.defaultName(DecisionSetup.presetOf(choice), overview)
            },
            url = when (choice) {
                is Provider.Existing -> choice.decision.url
                is Provider.Enable -> choice.decision.url.takeIf { choice.decision.urlParams.isEmpty() }.orEmpty()
                is Provider.Preset -> choice.preset.decision?.takeIf { it.urlParams.isEmpty() }?.url.orEmpty()
                Provider.Custom -> ""
            },
            model = DecisionSetup.initialModel(choice, overview),
        )
        step = DecisionStep.Form
    }

    val saved: () -> Unit = {
        pending = null
        form = DecisionFormValues()
        step = DecisionStep.Home
    }

    fun submit(request: SaveRequest) {
        val consent = DecisionSetup.consentFor(request, overview, provider?.let(DecisionSetup::presetOf))
        if (consent != null) {
            pending = request
            step = DecisionStep.Consent
        } else {
            actions.onSave(request, saved)
        }
    }

    // Each step keeps its own place.
    key(step) {
        when (step) {
            DecisionStep.Home -> DecisionHomePane(
                cap = cap,
                overview = overview,
                ui = ui,
                actions = actions,
                starting = starting,
                onChange = { step = DecisionStep.Providers },
            )
            DecisionStep.Providers -> DecisionProvidersPane(
                overview = overview,
                onBack = { step = DecisionStep.Home }.takeIf { configured },
                onChoose = ::choose,
            )
            DecisionStep.Form -> provider?.let { choice ->
                DecisionFormPane(
                    provider = choice,
                    overview = overview,
                    ui = ui,
                    values = form,
                    onValuesChange = { form = it },
                    onBack = { step = DecisionStep.Providers },
                    onProbe = actions.onProbe,
                    onSubmit = ::submit,
                    onRemove = { removal -> actions.onRemove(removal) { step = DecisionStep.Providers } },
                )
            }
            DecisionStep.Consent -> pending?.let { request ->
                val consent = DecisionSetup.consentFor(request, overview, provider?.let(DecisionSetup::presetOf))
                    ?: DecisionSetup.Consent(request.model, request.assignment.substringBefore('/'))
                DecisionConsentPane(
                    consent = consent,
                    saving = ui.saving,
                    error = ui.error,
                    onAllow = { actions.onSave(request.withConsent(), saved) },
                    onBack = { step = DecisionStep.Form },
                )
            }
        }
    }
}

/** The model that makes decisions now, and a check that it answers. */
@Composable
private fun DecisionHomePane(
    cap: CapabilityMeta,
    overview: ModelsOverview,
    ui: DecisionUiState,
    actions: DecisionActions,
    starting: Boolean,
    onChange: () -> Unit,
) = GroupedSheetPage(cap.title, detail = cap.description) {
    val assignment = DecisionSetup.assignment(overview)
    val display = overview.assignmentDisplays[DecisionSetup.ROLE]
    val assigned = DecisionSetup.assignedBackend(overview)
    val verifyTarget = assigned?.value ?: DecisionSetup.assignedTypeSafeModel(overview)?.let { "typesafe/$it" }
    val unavailable = !starting && (assignment?.kind == "unresolved" || assignment?.available == false)
    // A model that is gone has no name of its own, only the choice as it was saved.
    val saved = overview.modelSettings[DecisionSetup.ROLE]?.assignment
    GroupedSection(header = stringResource(R.string.models_in_use)) {
        val where = assigned?.decision?.let(DecisionSetup::where)
        GroupedRow(
            display?.modelName?.takeIf { it.isNotBlank() } ?: assignment?.model ?: saved ?: cap.title,
            caption = listOfNotNull(display?.providerLabel?.takeIf { it.isNotBlank() }, where).joinToString(" · ").ifEmpty { null },
            value = stringResource(modelStatus(starting, unavailable)),
            valueColor = if (unavailable) OmTheme.colors.warning else null,
            titleMark = shieldMark(display?.confidential == true),
            note = modelReason(assignment?.reason, assignment?.reasonCode).takeIf { unavailable },
            leading = { RowBrand(display?.providerId.orEmpty()) },
        )
        if (verifyTarget != null) VerifyRows(verifyTarget, ui.verify) { actions.onVerify(verifyTarget) }
        LinkRow(stringResource(R.string.decision_change_provider), onClick = onChange)
    }
    GroupedSection {
        ActionRow(stringResource(R.string.models_clear_assignment), danger = true, onClick = actions.onClear)
    }
}

/** Sends one invented decision, and says under it how the model answered. */
@Composable
private fun VerifyRows(target: String, state: VerifyState, onVerify: () -> Unit) {
    val done = (state as? VerifyState.Done)?.takeIf { it.assignment == target }
    ActionRow(
        stringResource(R.string.decision_verify),
        caption = stringResource(R.string.decision_verify_about).takeIf { done == null },
        busy = state is VerifyState.Running && state.assignment == target,
        onClick = onVerify,
    )
    done?.let {
        RowOutcome(
            DecisionSetup.verifyText(it.result, target.substringAfter('/')),
            failed = !it.result.ok,
            Modifier.testTag("decision-verify-result"),
        )
    }
}

@Composable
private fun DecisionProvidersPane(overview: ModelsOverview, onBack: (() -> Unit)?, onChoose: (Provider) -> Unit) = GroupedSheetPage(
    stringResource(R.string.backends_choose_provider),
    detail = stringResource(R.string.decision_providers_about),
    onBack = onBack,
) {
    val groups = DecisionSetup.providerGroups(overview)
    ProviderRows(stringResource(R.string.decision_your_backends), groups.yours, overview, onChoose)
    ProviderRows(stringResource(R.string.decision_built_in), groups.builtIn, overview, onChoose)
    ProviderRows(stringResource(R.string.decision_add_provider), groups.add, overview, onChoose)
}

@Composable
private fun ProviderRows(header: String, providers: List<Provider>, overview: ModelsOverview, onChoose: (Provider) -> Unit) {
    if (providers.isEmpty()) return
    GroupedSection(header) {
        providers.forEach { provider ->
            val tag = when (provider) {
                is Provider.Existing -> provider.key
                is Provider.Enable -> provider.key
                else -> DecisionSetup.brandId(provider)
            }
            val reference = stringResource(R.string.decision_reference).takeIf { (provider as? Provider.Preset)?.preset?.isTypeSafe == true }
            GroupedRow(
                provider.title,
                caption = listOfNotNull(reference, DecisionSetup.subtitle(provider)).joinToString(" · "),
                value = stringResource(R.string.models_in_use).takeIf { DecisionSetup.isCurrent(provider, overview) },
                modifier = Modifier.testTag("decision-provider-$tag"),
                titleMark = shieldMark(DecisionSetup.isConfidential(provider)),
                leading = { RowBrand(DecisionSetup.brandId(provider)) },
                opensPage = true,
                onClick = { onChoose(provider) },
            )
        }
    }
}

/** What one provider needs before its decision models can be used, and which of them to use. */
@Composable
private fun DecisionFormPane(
    provider: Provider,
    overview: ModelsOverview,
    ui: DecisionUiState,
    values: DecisionFormValues,
    onValuesChange: (DecisionFormValues) -> Unit,
    onBack: () -> Unit,
    onProbe: (ProbeTarget) -> Unit,
    onSubmit: (SaveRequest) -> Unit,
    onRemove: (DecisionSetup.Removal) -> Unit,
) {
    val preset = DecisionSetup.presetOf(provider)
    val wire = preset?.decision
    val existing = provider as? Provider.Existing
    val enable = provider as? Provider.Enable
    val typesafe = preset?.isTypeSafe == true && provider is Provider.Preset
    // A new backend, made from a preset or from "Other server".
    val isNew = (provider is Provider.Preset && !typesafe) || provider is Provider.Custom
    // A decision URL with `{param}` placeholders asks for each value.
    val paramsWire = wire?.takeIf { (isNew || enable != null) && it.urlParams.isNotEmpty() }
    val askParams = paramsWire != null
    val askUrl = !typesafe && !askParams && enable == null && (preset == null || preset.isLocal)
    val keyRequired = DecisionSetup.keyRequired(provider, overview, ui.typesafeKey)

    val filled = (paramsWire?.let { DecisionSetup.fillUrl(it, values.urlParams) } as? DecisionSetup.FilledUrl.Ok)?.url
    val typedUrl = values.url.trim().takeIf { DecisionSetup.urlError(it) == null }
    val url = when {
        askParams -> filled
        askUrl -> typedUrl
        existing != null -> existing.decision.url
        else -> wire?.url
    }

    // A server of the operator's own lists its installed models.
    val canProbe = DecisionSetup.canProbe(provider) && !typesafe
    val probeTarget: ProbeTarget? = when {
        !canProbe -> null
        existing != null -> ProbeTarget.Saved(existing.key)
        url != null -> ProbeTarget.Unsaved(DecisionSetup.unsavedProbe(provider, url, values.apiKey))
        else -> null
    }
    if (existing != null && canProbe) {
        LaunchedEffect(existing.key) { onProbe(ProbeTarget.Saved(existing.key)) }
    }
    val unsavedLocalPreset = preset?.takeIf { (isNew || enable != null) && it.isLocal }
    if (unsavedLocalPreset != null) {
        // A local preset's server is listed once, at its default address; a
        // backend gaining decisions is listed with the key it already has.
        LaunchedEffect(unsavedLocalPreset.id, enable?.key) { probeTarget?.let(onProbe) }
    }

    val nameError = if (isNew) values.name.takeIf { it.isNotEmpty() }?.let { DecisionSetup.nameError(it, overview) } else null
    val canSave = !ui.saving && values.model.isNotBlank() && nameError == null &&
        (!isNew || values.name.isNotBlank()) &&
        (typesafe || url != null) && (!keyRequired || values.apiKey.isNotBlank())
    val showKey = if (enable != null) {
        keyRequired
    } else {
        typesafe || keyRequired || DecisionSetup.keyStored(provider, overview, ui.typesafeKey) ||
            preset == null || preset.isLocal || wire?.keyRequired == true
    }

    BackHandler(onBack = onBack)
    GroupedSheetBody(
        title = provider.title,
        cancelTitle = stringResource(R.string.gateway_settings_back),
        onCancel = onBack,
        detail = formAbout(provider, isNew),
        confirm = SheetConfirm(
            stringResource(if (ui.saving) R.string.gateway_settings_saving else R.string.decision_save),
            enabled = canSave,
        ) {
            onSubmit(
                when {
                    typesafe -> SaveRequest.TypeSafe(model = values.model.trim(), apiKey = values.apiKey.trim().ifEmpty { null })
                    existing != null -> DecisionSetup.existingBackendSave(existing, url.orEmpty(), values.apiKey, values.model)
                    enable != null -> DecisionSetup.enableSave(enable, url.orEmpty(), values.apiKey, values.model)
                    else -> DecisionSetup.newBackendSave(values.name, preset, url.orEmpty(), values.apiKey, values.model)
                },
            )
        },
    ) {
        if (isNew || askParams || askUrl || showKey) {
            GroupedSection {
                if (isNew) {
                    FormField(
                        stringResource(R.string.gateway_settings_name),
                        values.name,
                        "my-decision-server",
                        problem = nameError,
                        hint = stringResource(R.string.decision_name_hint),
                    ) { onValuesChange(values.copy(name = it)) }
                }
                paramsWire?.let { AddressParts(it, values, filled, onValuesChange) }
                if (askUrl) {
                    FormField(
                        stringResource(R.string.backends_decision_url),
                        values.url,
                        wire?.url ?: "http://127.0.0.1:8080/v1/systemone",
                        problem = values.url.takeIf { it.isNotEmpty() }?.let(DecisionSetup::urlError),
                        hint = stringResource(R.string.backends_decision_url_hint),
                        keyboardType = KeyboardType.Uri,
                    ) { onValuesChange(values.copy(url = it)) }
                }
                if (showKey) KeyRows(provider, overview, ui, keyRequired, values.apiKey) { onValuesChange(values.copy(apiKey = it)) }
            }
        }

        val probe = probeTarget?.let { ui.probes[it.id] }
        val probed = ((probe as? ProbeState.Done)?.result?.models).orEmpty()
        ModelRows(
            value = values.model,
            suggestions = DecisionSetup.modelSuggestions(wire, probed),
            probe = probe,
            onList = probeTarget?.takeIf { existing == null && probe != ProbeState.Running }?.let { target -> { onProbe(target) } },
            onValueChange = { onValuesChange(values.copy(model = it)) },
        )
        ui.error?.let { GroupedSection { NoteRow(it, Tone.DANGER) } }
        existing?.let { RemoveProvider(it, DecisionSetup.removalFor(it, overview), enabled = !ui.saving, onRemove) }
    }
}

/** Where the provider runs, and what choosing it changes. */
@Composable
private fun formAbout(provider: Provider, isNew: Boolean): String {
    val preset = DecisionSetup.presetOf(provider)
    val existing = provider as? Provider.Existing
    val enable = provider as? Provider.Enable
    val place = when {
        existing != null -> listOfNotNull(preset?.name, DecisionSetup.where(existing.decision)).joinToString(" · ")
        enable != null -> stringResource(R.string.decision_adds_to, enable.preset.name)
        preset == null -> stringResource(R.string.decision_own_server)
        preset.isLocal -> DecisionSetup.localPlace(preset.decision?.url.orEmpty())
        else -> stringResource(R.string.decision_hosted)
    }
    val note = preset?.decision?.note?.takeIf { existing == null && it.isNotBlank() }
    val shared = when {
        enable != null && enable.backend.hasApiKey == true -> stringResource(R.string.decision_uses_saved_key)
        preset != null && isNew && preset.hasOpenAiApi -> stringResource(R.string.decision_adds_both, preset.name)
        else -> null
    }
    return listOfNotNull(place.ifEmpty { null }, note, shared).joinToString("\n")
}

/** The parts of an address that differ for each account, and the address they make. */
@Composable
private fun AddressParts(
    wire: ProviderDecisionPreset,
    values: DecisionFormValues,
    filled: String?,
    onValuesChange: (DecisionFormValues) -> Unit,
) {
    wire.urlParams.forEach { param ->
        FormField(param.label, values.urlParams[param.key].orEmpty(), param.placeholder) {
            onValuesChange(values.copy(urlParams = values.urlParams + (param.key to it)))
        }
    }
    filled?.let { JoinedNote(it) }
}

@Composable
private fun KeyRows(
    provider: Provider,
    overview: ModelsOverview,
    ui: DecisionUiState,
    required: Boolean,
    value: String,
    onChange: (String) -> Unit,
) {
    val preset = DecisionSetup.presetOf(provider)
    val existing = provider as? Provider.Existing
    val backend = existing?.backend ?: (provider as? Provider.Enable)?.backend
    val stored = DecisionSetup.keyStored(provider, overview, ui.typesafeKey)
    val unknown = (DecisionSetup.typesafeKeyFor(overview, ui.typesafeKey) as? DecisionSetup.KeyState.Unknown)
        ?.takeIf { preset?.isTypeSafe == true && provider is Provider.Preset }
    FormField(
        stringResource(if (required) R.string.backends_api_key else R.string.backends_api_key_optional),
        value,
        placeholder = if (stored) SAVED_KEY else stringResource(R.string.backends_key_not_set),
        secret = true,
        hint = listOfNotNull(
            when {
                stored -> stringResource(R.string.decision_key_saved)
                required -> null
                unknown != null -> stringResource(R.string.decision_key_unknown)
                else -> stringResource(R.string.backends_api_key_hint)
            },
            stringResource(R.string.decision_key_shared).takeIf { backend?.hasOpenAiApi == true },
        ).joinToString(" ").ifEmpty { null },
        onChange = onChange,
    )
    unknown?.let { JoinedNote(stringResource(R.string.decision_key_check_failed, it.reason), Tone.WARNING) }
    existing?.decision?.apiKeySecretError?.let { JoinedNote(it, Tone.WARNING) }
    val keyPage = preset?.decision?.keyUrl?.takeIf { it.isNotBlank() }
    if (preset != null && keyPage != null) {
        val browser = LocalUriHandler.current
        ActionRow(stringResource(R.string.decision_get_key, preset.name)) { runCatching { browser.openUri(keyPage) } }
    }
}

/** The model's id, typed or picked from what the provider and the server offer. */
@Composable
private fun ModelRows(
    value: String,
    suggestions: List<DecisionSetup.ModelSuggestion>,
    probe: ProbeState?,
    /** Asks the server for its models, where it can be asked. */
    onList: (() -> Unit)?,
    onValueChange: (String) -> Unit,
) = GroupedSection {
    FormField(
        stringResource(R.string.decision_model),
        value,
        suggestions.firstOrNull()?.option?.id ?: stringResource(R.string.models_model_id_placeholder),
        onChange = onValueChange,
    )
    val query = value.trim()
    // A picked suggestion keeps the whole list on screen, so another can be picked instead.
    val picked = suggestions.any { it.option.id == query }
    val shown = suggestions.filter { query.isEmpty() || picked || it.option.id.contains(query, ignoreCase = true) }
    shown.take(MAX_SUGGESTIONS).forEach { suggestion ->
        val installed = stringResource(R.string.decision_on_server).takeIf { suggestion.installed }
        PickRow(
            suggestion.option.id,
            selected = suggestion.option.id == query,
            caption = listOfNotNull(installed, DecisionSetup.modelHint(suggestion.option).ifEmpty { null }).joinToString(" · ").ifEmpty { null },
            modifier = Modifier.testTag("decision-model-${suggestion.option.id}"),
        ) { onValueChange(suggestion.option.id) }
    }
    if (shown.size > MAX_SUGGESTIONS) NoteRow(stringResource(R.string.decision_more_models, shown.size - MAX_SUGGESTIONS))
    when (probe) {
        ProbeState.Running -> WaitingRow(stringResource(R.string.decision_listing))
        is ProbeState.Done -> when {
            !probe.result.ok -> NoteRow(probe.result.reason ?: stringResource(R.string.decision_not_listed), Tone.WARNING)
            probe.result.listed && probe.result.models.isEmpty() -> NoteRow(stringResource(R.string.decision_no_models))
            else -> Unit
        }
        null -> Unit
    }
    onList?.let { ActionRow(stringResource(R.string.decision_list_models), onClick = it) }
}

private const val MAX_SUGGESTIONS = 6

/** Stands for a key the gateway has, which it never shows. */
private const val SAVED_KEY = "••••••••"

@Composable
private fun RemoveProvider(existing: Provider.Existing, removal: DecisionSetup.Removal, enabled: Boolean, onRemove: (DecisionSetup.Removal) -> Unit) {
    var confirming by remember { mutableStateOf(false) }
    val whole = removal.wholeBackend
    GroupedSection {
        ActionRow(
            stringResource(if (whole) R.string.decision_remove_backend else R.string.decision_stop_using),
            enabled = enabled,
            danger = true,
        ) { confirming = true }
    }
    if (confirming) {
        val turnedOff = stringResource(R.string.decision_turned_off).takeIf { removal.clearAssignment }
        val consequence = stringResource(if (whole) R.string.decision_key_deleted else R.string.decision_models_stay)
        Confirm(
            title = stringResource(if (whole) R.string.models_remove_title else R.string.decision_stop_title, existing.key),
            text = listOfNotNull(turnedOff, consequence).joinToString(" "),
            action = stringResource(if (whole) R.string.models_remove else R.string.decision_stop),
            onDismiss = { confirming = false },
        ) { onRemove(removal) }
    }
}

/** Asks before text leaves the gateway's computer for a provider's. */
@Composable
private fun DecisionConsentPane(
    consent: DecisionSetup.Consent,
    saving: Boolean,
    error: String?,
    onAllow: () -> Unit,
    onBack: () -> Unit,
) {
    BackHandler(onBack = onBack)
    GroupedSheetBody(
        title = stringResource(R.string.decision_consent_title),
        cancelTitle = stringResource(R.string.decision_not_now),
        onCancel = onBack,
        confirm = SheetConfirm(
            stringResource(if (saving) R.string.gateway_settings_saving else R.string.decision_consent_allow),
            enabled = !saving,
            onConfirm = onAllow,
        ),
    ) {
        GroupedSection {
            GroupedContent {
                DecisionSetup.consentBody(consent).forEach {
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary)
                }
            }
        }
        error?.let { GroupedSection { NoteRow(it, Tone.DANGER) } }
    }
}
