// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.ModelBehaviorSettings
import dev.omnesis.android.transport.dto.ModelBehaviorValues
import dev.omnesis.android.transport.dto.ModelControlDescriptor
import dev.omnesis.android.transport.dto.ModelControlInfo
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.settings.gateway.ChoiceRow
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.number

/**
 * The rows of a group that set how the model in use reasons. Each saves as it is changed; how that went is the last
 * row. A saved value that the model stopped offering has to be cleared before anything else can be set.
 */
@Composable
internal fun ModelBehaviorControlsSection(
    settings: ModelBehaviorSettings?,
    info: ModelControlInfo?,
    busy: Boolean = false,
    error: String? = null,
    status: String? = null,
    resetEpoch: Int = 0,
    onSave: (String, ModelBehaviorValues) -> Unit = { _, _ -> },
    onBudgetChange: (String, ModelBehaviorValues?) -> Unit = { _, _ -> },
) {
    val assignment = settings?.assignment?.takeIf { it.isNotBlank() } ?: return
    val controls = info?.controls.orEmpty()
    if (controls.isEmpty() && !ModelBehaviorPresentation.hasSavedOverrides(settings)) {
        BehaviorOutcome(error, status)
        return
    }
    val hasRemovedOverrides = ModelBehaviorPresentation.hasRemovedOverrides(settings, info)
    if (ModelBehaviorPresentation.hasUnavailableOverrides(settings, info)) {
        NoteRow(
            stringResource(if (hasRemovedOverrides) R.string.models_overrides_removed else R.string.models_overrides_unavailable),
            Tone.WARNING,
        )
    }

    var enabled by remember(assignment, resetEpoch, settings.values.reasoningEnabled) {
        mutableStateOf(settings.values.reasoningEnabled)
    }
    var effort by remember(assignment, resetEpoch, settings.values.reasoningEffort) {
        mutableStateOf(settings.values.reasoningEffort)
    }
    var budgetText by remember(assignment, resetEpoch, settings.values.reasoningBudgetTokens) {
        mutableStateOf(settings.values.reasoningBudgetTokens?.toString().orEmpty())
    }
    val controlsEnabled = !busy && !hasRemovedOverrides
    val keys = controls.map { it.key }.toSet()
    val budgetDescriptor = controls.firstOrNull { it.key == "reasoningBudgetTokens" }
    fun budgetIsValid(): Boolean {
        val budget = budgetText.toIntOrNull()
        val min = budgetDescriptor?.min
        val max = budgetDescriptor?.max
        return budgetDescriptor == null || budgetText.isEmpty() ||
            (budget == -1 && min == -1) ||
            (budget != null && budget >= 0 &&
                (min == null || min == -1 || budget >= min) &&
                (max == null || budget <= max))
    }
    fun draftValues() = ModelBehaviorValues(
        reasoningEnabled = enabled.takeIf { "reasoningEnabled" in keys },
        reasoningEffort = effort.takeIf { enabled != false && "reasoningEffort" in keys },
        reasoningBudgetTokens = budgetText.toIntOrNull().takeIf { enabled != false && "reasoningBudgetTokens" in keys },
    )
    fun validDraft(): ModelBehaviorValues? {
        val values = draftValues()
        return values.takeIf {
            budgetIsValid() && !hasRemovedOverrides &&
                !ModelBehaviorPresentation.hasUnavailableOverrides(settings.copy(values = values), info)
        }
    }
    fun saveValidDraft() {
        validDraft()?.let { onSave(assignment, it) }
    }

    controls.forEach { descriptor ->
        when (descriptor.key) {
            "reasoningEnabled" -> ReasoningRow(descriptor, enabled, controlsEnabled) { value ->
                enabled = value
                if (value == false) {
                    effort = null
                    budgetText = ""
                } else if (value == true) {
                    if ("reasoningEffort" in descriptor.exclusiveWith) effort = null
                    if ("reasoningBudgetTokens" in descriptor.exclusiveWith) budgetText = ""
                }
                saveValidDraft()
            }
            "reasoningEffort" -> EffortRow(descriptor, effort, controlsEnabled && enabled != false) { value ->
                effort = value
                if (value != null && "reasoningBudgetTokens" in descriptor.exclusiveWith) budgetText = ""
                if (value != null && "reasoningEnabled" in descriptor.exclusiveWith) enabled = null
                saveValidDraft()
            }
            "reasoningBudgetTokens" -> BudgetRows(
                descriptor,
                budgetText,
                valid = budgetIsValid(),
                enabled = controlsEnabled && enabled != false,
            ) { value ->
                val byToggle = value == "-1" || budgetText == "-1"
                budgetText = value
                if (value.isNotEmpty() && "reasoningEffort" in descriptor.exclusiveWith) effort = null
                if (value.isNotEmpty() && "reasoningEnabled" in descriptor.exclusiveWith) enabled = null
                if (byToggle) saveValidDraft() else onBudgetChange(assignment, validDraft())
            }
        }
    }
    BehaviorOutcome(error, status)
    if (hasRemovedOverrides) {
        ActionRow(stringResource(R.string.models_reset_behavior), enabled = !busy) {
            enabled = null
            effort = null
            budgetText = ""
            onSave(assignment, ModelBehaviorValues())
        }
    }
}

@Composable
private fun BehaviorOutcome(error: String?, status: String?) {
    if (error != null) {
        JoinedNote(error, Tone.DANGER)
    } else if (status != null) {
        JoinedNote(status)
    }
}

@Composable
private fun ReasoningRow(descriptor: ModelControlDescriptor, selected: Boolean?, enabled: Boolean, onSelect: (Boolean?) -> Unit) = ChoiceRow(
    descriptor.label,
    listOf(null, true, false),
    selected,
    enabled,
    name = {
        stringResource(
            when (it) {
                null -> R.string.models_default
                true -> R.string.gateway_settings_on
                false -> R.string.gateway_settings_off
            },
        )
    },
    onSelect = onSelect,
)

@Composable
private fun EffortRow(descriptor: ModelControlDescriptor, selected: String?, enabled: Boolean, onSelect: (String?) -> Unit) = ChoiceRow(
    descriptor.label,
    listOf(null) + descriptor.values,
    selected,
    enabled,
    name = {
        when (it) {
            null -> stringResource(R.string.models_default)
            // A saved value that the model no longer offers.
            !in descriptor.values -> stringResource(R.string.models_choose_value)
            else -> it
        }
    },
    onSelect = onSelect,
)

/** How many tokens the model may reason with, and whether there is a limit at all when the model lets that be lifted. */
@Composable
private fun BudgetRows(descriptor: ModelControlDescriptor, text: String, valid: Boolean, enabled: Boolean, onChange: (String) -> Unit) {
    val unlimited = text == "-1"
    if (descriptor.min == -1) {
        ToggleRow(stringResource(R.string.models_budget_unlimited), unlimited, enabled) { onChange(if (it) "-1" else "") }
    }
    val min = descriptor.min?.takeIf { it > 0 }?.let(::number)
    val max = descriptor.max?.let(::number)
    val hint = when {
        min != null && max != null -> stringResource(R.string.models_budget_between, min, max)
        min != null -> stringResource(R.string.models_budget_from, min)
        max != null -> stringResource(R.string.models_budget_up_to, max)
        else -> stringResource(R.string.models_budget_blank)
    }
    if (!unlimited) {
        FormField(
            descriptor.label,
            text,
            placeholder = stringResource(R.string.models_default),
            problem = stringResource(R.string.models_budget_out_of_range).takeIf { !valid },
            hint = hint,
            enabled = enabled,
            keyboardType = KeyboardType.Number,
        ) { typed -> if (typed.all(Char::isDigit)) onChange(typed) }
    }
}
