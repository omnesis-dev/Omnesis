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
import dev.omnesis.android.ui.access.AccessSecondaryButton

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
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
        SetupHeading(stringResource(R.string.add_source_creds_title, ask.providerName))
        when {
            page < 0 -> Introduction(ask.spec, onStart = { page = 0 }, onSkip = { page = steps.size })
            page < steps.size -> GuideStep(steps[page], page, steps.size, onNext = { page += 1 }, onBack = { page -= 1 })
            else -> CredentialsForm(ask, isSaving, problem, onSubmit, onBack = { page -= 1 })
        }
    }
}

@Composable
private fun Introduction(spec: SourceCredentialsSpec, onStart: () -> Unit, onSkip: () -> Unit) {
    var showsWhy by rememberSaveable { mutableStateOf(false) }
    if (spec.intro.isNotEmpty()) MarkdownText(spec.intro, color = OmTheme.colors.textPrimary, style = SetupBody)
    if (spec.why.isNotEmpty()) {
        SetupDisclosure(stringResource(R.string.add_source_creds_why), showsWhy, { showsWhy = !showsWhy }) {
            MarkdownText(spec.why, color = OmTheme.colors.textSecondary, style = SetupBody)
        }
    }
    spec.estMinutes?.let { SetupLead(stringResource(R.string.add_source_creds_minutes, it.toString())) }
    if (spec.steps.isNotEmpty()) AccessPrimaryButton(stringResource(R.string.add_source_creds_start), enabled = true, onClick = onStart)
    AccessSecondaryButton(stringResource(R.string.add_source_creds_have), onClick = onSkip)
}

@Composable
private fun GuideStep(step: SourceCredentialsSpec.Step, index: Int, count: Int, onNext: () -> Unit, onBack: () -> Unit) {
    val browser = LocalUriHandler.current
    Text(
        stringResource(R.string.add_source_creds_step, (index + 1).toString(), count.toString()),
        style = SetupSmall,
        color = OmTheme.colors.textSecondary,
    )
    SetupHeading(step.title, step.body)
    step.url?.takeIf(SignInAddress::isWebPage)?.let { url ->
        AccessSecondaryButton(stringResource(R.string.add_source_creds_open_page)) { browser.openWebPage(url) }
    }
    AccessPrimaryButton(stringResource(R.string.add_source_continue), enabled = true, onClick = onNext)
    SetupQuietButton(stringResource(R.string.add_source_back), onClick = onBack)
}

@Composable
private fun CredentialsForm(ask: CredentialsAsk, isSaving: Boolean, problem: Words?, onSubmit: (Map<String, String>) -> Unit, onBack: () -> Unit) {
    // Secrets are kept out of saved state.
    var values by remember { mutableStateOf(ask.spec.fields.associate { it.name to it.defaultValue.orEmpty() }) }
    var problems by remember { mutableStateOf<Map<String, Words>>(emptyMap()) }
    SetupHeading(
        stringResource(R.string.add_source_creds_paste_title),
        if (ask.isAccount) stringResource(R.string.add_source_creds_collect_only)
        else stringResource(R.string.add_source_creds_saved_on, ask.deviceName),
    )
    ask.spec.fields.forEach { field ->
        SetupTextInput(
            field.label,
            values[field.name].orEmpty(),
            { values = values + (field.name to it) },
            field.placeholder,
            isSecret = field.secret,
            problem = problems[field.name]?.text(),
        )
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
        if (problems.isEmpty()) onSubmit(values.mapValues { it.value.trim() })
    }
    SetupQuietButton(stringResource(R.string.add_source_back), enabled = !isSaving, onClick = onBack)
}
