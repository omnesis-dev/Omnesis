// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import dev.omnesis.android.R
import dev.omnesis.android.transport.SettingDraft
import dev.omnesis.android.transport.dto.SourceSettingField
import dev.omnesis.android.transport.settingText
import dev.omnesis.android.transport.settingValueProblem
import dev.omnesis.android.transport.settingWireValue
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.transport.sourcesetup.SourceFormField
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.matchesPattern
import kotlinx.serialization.json.JsonElement

/**
 * The values asked for before a source is added: its own form, and the settings that can be chosen
 * now because they apply from the first sync.
 */
data class AddSourceForm(
    val fields: List<SourceFormField>,
    /** Settings beyond the form, the source's own first. */
    val settings: List<SourceSettingField> = emptyList(),
    /** Names in [settings] that Omnesis owns; the rest are the source's. */
    val omnesisSettings: Set<String> = emptySet(),
    private val hostChecked: Set<String> = emptySet(),
    val values: Map<String, String> = emptyMap(),
    val drafts: Map<String, SettingDraft> = emptyMap(),
    val problems: Map<String, Words> = emptyMap(),
) {
    /** A value only the computer itself can check. */
    data class Check(val name: String, val value: String)

    val isEmpty: Boolean get() = fields.isEmpty() && settings.isEmpty()

    fun withValue(name: String, value: String) = copy(values = values + (name to value))

    fun withDraft(name: String, draft: SettingDraft?) = copy(drafts = if (draft == null) drafts - name else drafts + (name to draft))

    /** The source's own values, the form's and the chosen settings' alike. */
    val params: Map<String, String>
        get() = values.filterValues { it.isNotEmpty() } +
            chosen.filterKeys { it !in omnesisSettings }.mapValues { settingText(it.value) }

    /** Omnesis's own settings, as the add sends them. */
    val chosenSettings: Map<String, JsonElement> get() = chosen.filterKeys { it in omnesisSettings }

    private val chosen: Map<String, JsonElement>
        get() = buildMap {
            for (field in settings) {
                val draft = drafts[field.name]?.takeIf { it != SettingDraft.Unset } ?: continue
                val value = settingWireValue(field, draft)
                if (settingText(value).isNotEmpty()) put(field.name, value)
            }
        }

    /** What is wrong with the values as they stand, by field name, before the computer is asked about any of them. */
    fun localProblems(): Map<String, Words> {
        val typed = values
        return buildMap {
            for (field in fields) {
                if (field.required && typed[field.name].isNullOrBlank()) put(field.name, words(R.string.add_source_param_required, field.label))
            }
            for (field in settings) {
                val draft = drafts[field.name]?.takeUnless { it is SettingDraft.Text && it.text.isEmpty() } ?: continue
                settingValueProblem(field, draft)?.let { put(field.name, Words.Said(it)) }
            }
        }
    }

    /** The values only the computer itself can check. */
    val checks: List<Check>
        get() {
            val typed = fields.map { it to values[it.name].orEmpty() }
                .filter { (field, value) -> value.isNotEmpty() || field.validateWhenEmpty }
                .map { (field, value) -> Check(field.name, value) }
            val params = params
            return typed + hostChecked.sorted().mapNotNull { name -> params[name]?.let { Check(name, it) } }
        }

    companion object {
        /** The form for adding [offer] on [device]. */
        fun adding(offer: SourceOffer, device: HostDevice?): AddSourceForm {
            val declared = offer.settings?.takeIf { device?.appliesSettings == true } ?: return AddSourceForm(offer.params)
            val onForm = offer.params.mapTo(HashSet()) { it.name }
            val own = declared.filter { it.name !in onForm }
            val ownNames = own.mapTo(HashSet()) { it.name }
            val shared = offer.frameworkSettings.filter { it.name !in ownNames }
            return AddSourceForm(
                fields = offer.params,
                settings = own + shared,
                omnesisSettings = shared.mapTo(HashSet()) { it.name },
                hostChecked = offer.hostCheckedSettings intersect ownNames,
            )
        }

        /** The form for what one computer keeps for itself. */
        fun memberOf(offer: SourceOffer) = AddSourceForm(offer.memberParams)
    }
}

/** What is wrong with the pasted credentials, by field name. */
internal fun SourceCredentialsSpec.problems(values: Map<String, String>): Map<String, Words> = buildMap {
    for (field in shownFields) {
        val value = values[field.name].orEmpty().trim()
        if (value.isEmpty()) {
            put(field.name, words(R.string.add_source_param_required, field.label))
        } else if (!value.matchesPattern(field.pattern)) {
            put(field.name, field.patternHint?.let(Words::Said) ?: words(R.string.add_source_creds_invalid, field.label))
        }
    }
}

/** What is wrong with the values typed into a sign-in's own form, by field name. */
internal fun List<SourceFormField>.problems(values: Map<String, String>): Map<String, Words> = buildMap {
    for (field in this@problems) {
        val value = values[field.name].orEmpty().trim()
        if (value.isEmpty()) {
            if (field.required) put(field.name, words(R.string.add_source_param_required, field.label))
        } else if (!value.matchesPattern(field.pattern)) {
            put(field.name, field.patternHint?.let(Words::Said) ?: words(R.string.add_source_param_invalid))
        }
    }
}
