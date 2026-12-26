// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.sourcesetup.SignInAddress
import dev.omnesis.android.transport.sourcesetup.SourceCredentialsSpec
import dev.omnesis.android.ui.access.AccessPrimaryButton
import dev.omnesis.android.ui.common.FoldedGroup
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedMenu
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedSecondaryButton
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.NoteTone
import dev.omnesis.android.ui.common.RowGroup

/** Walks through getting a provider's credentials, then takes them. */
@Composable
internal fun CredentialsWizard(
    ask: CredentialsAsk,
    isSaving: Boolean,
    problem: Words?,
    /** The step shown first; one past the last is the form. */
    initialPage: Int = -1,
    onSubmit: (Map<String, String>) -> Unit,
) {
    val steps = ask.spec.steps
    var page by rememberSaveable { mutableIntStateOf(initialPage) }
    // What was picked in the steps, by field name.
    var choices by rememberSaveable { mutableStateOf(emptyMap<String, String>()) }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
        when {
            page < 0 -> Introduction(ask, onStart = { page = 0 }, onSkip = { page = steps.size })
            page < steps.size -> GuideStep(
                ask.spec, page, choices,
                onChoose = { field, value -> choices = choices + (field to value) },
                onNext = { page += 1 },
                onBack = { page -= 1 },
            )
            else -> CredentialsForm(ask, isSaving, problem, onSubmit = { onSubmit(ask.spec.filled(it, choices)) }, onBack = { page -= 1 })
        }
    }
}

@Composable
private fun Introduction(ask: CredentialsAsk, onStart: () -> Unit, onSkip: () -> Unit) {
    val spec = ask.spec
    SetupQuestion(stringResource(R.string.add_source_creds_title, ask.providerName))
    if (spec.intro.isNotEmpty()) MarkdownText(spec.intro, color = OmTheme.colors.textPrimary, style = SetupBody)
    spec.estMinutes?.let { SetupLead(stringResource(R.string.add_source_creds_minutes, it.toString())) }
    if (spec.steps.isNotEmpty()) AccessPrimaryButton(stringResource(R.string.add_source_creds_start), enabled = true, onClick = onStart)
    RowGroup { link(text(R.string.add_source_creds_have), onClick = onSkip) }
    if (spec.why.isNotEmpty()) {
        FoldedGroup(stringResource(R.string.add_source_creds_why)) {
            MarkdownText(spec.why, color = OmTheme.colors.textSecondary, style = SetupBody)
        }
    }
}

@Composable
private fun GuideStep(
    spec: SourceCredentialsSpec,
    index: Int,
    choices: Map<String, String>,
    onChoose: (field: String, value: String) -> Unit,
    onNext: () -> Unit,
    onBack: () -> Unit,
) {
    val browser = LocalUriHandler.current
    val step = spec.steps[index]
    Text(
        stringResource(R.string.add_source_creds_step, (index + 1).toString(), spec.steps.size.toString()),
        style = SetupSmall,
        color = OmTheme.colors.textSecondary,
    )
    SetupHeading(step.title)
    spec.choiceOn(step)?.let { field ->
        val value = choices[field.name] ?: field.defaultValue
        val chosen = field.options.firstOrNull { it.value == value }?.label ?: stringResource(R.string.add_source_choose_one)
        RowGroup {
            row { GroupedContent { GroupedMenu(field.label, chosen, field.options.map { it.value to it.label }) { onChoose(field.name, it) } } }
        }
    }
    // What a step has the person enter elsewhere is written as code.
    MarkdownText(spec.bodyOf(step, choices), color = OmTheme.colors.textPrimary, style = SetupBody, copyableCode = true)
    step.url?.takeIf(SignInAddress::isWebPage)?.let { url ->
        GroupedSecondaryButton(stringResource(R.string.add_source_creds_open_page)) { browser.openWebPage(url) }
    }
    AccessPrimaryButton(stringResource(R.string.add_source_continue), enabled = true, onClick = onNext)
    SetupQuietButton(stringResource(R.string.add_source_back), onClick = onBack)
}

@Composable
private fun CredentialsForm(ask: CredentialsAsk, isSaving: Boolean, problem: Words?, onSubmit: (Map<String, String>) -> Unit, onBack: () -> Unit) {
    // Secrets are kept out of saved state.
    var values by remember { mutableStateOf(ask.spec.shownFields.associate { it.name to it.defaultValue.orEmpty() }) }
    var problems by remember { mutableStateOf<Map<String, Words>>(emptyMap()) }
    SetupHeading(
        stringResource(R.string.add_source_creds_paste_title),
        if (ask.isAccount) stringResource(R.string.add_source_creds_collect_only)
        else stringResource(R.string.add_source_creds_saved_on, ask.deviceName),
    )
    RowGroup {
        ask.spec.shownFields.forEach { field ->
            row {
                GroupedContent {
                    val wrong = problems[field.name]?.text()
                    GroupedTextField(
                        field.label,
                        values[field.name].orEmpty(),
                        { values = values + (field.name to it) },
                        placeholder = field.placeholder,
                        secret = field.secret,
                        problem = wrong,
                    )
                    wrong?.let { GroupedOutcome(it, failed = true) }
                }
            }
        }
    }
    problem?.let { SetupNote(NoteTone.DANGER, text = it.text()) }
    AccessPrimaryButton(
        stringResource(
            when {
                isSaving -> R.string.add_source_creds_saving
                ask.isAccount -> R.string.add_source_continue
                else -> R.string.add_source_creds_save
            },
        ),
        enabled = !isSaving,
    ) {
        problems = ask.spec.problems(values)
        if (problems.isEmpty()) onSubmit(values)
    }
    SetupQuietButton(stringResource(R.string.add_source_back), enabled = !isSaving, onClick = onBack)
}
