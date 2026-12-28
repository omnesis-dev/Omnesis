// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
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
import dev.omnesis.android.ui.settings.gateway.CopyButton

/** Walks through getting a provider's credentials, then takes them. */
@Composable
internal fun CredentialsWizard(
    ask: CredentialsAsk,
    isSaving: Boolean,
    problem: Words?,
    /** The step shown first; one past the last is the form. */
    initialPage: Int = if (ask.opensOnFields) ask.spec.steps.size else -1,
    onSubmit: (Map<String, String>) -> Unit,
) {
    val steps = ask.spec.steps
    var page by rememberSaveable { mutableIntStateOf(initialPage) }
    var sawSteps by rememberSaveable { mutableStateOf(false) }
    // What was picked in the steps, by field name.
    var choices by rememberSaveable { mutableStateOf(ask.choices) }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
        when {
            page < 0 -> Introduction(ask, onStart = { page = 0 }, onSkip = { page = steps.size })
            page < steps.size -> GuideStep(
                ask.spec, page, choices,
                onChoose = { field, value -> choices = choices + (field to value) },
                onNext = {
                    page += 1
                    sawSteps = sawSteps || page == steps.size
                },
                onBack = { page -= 1 },
            )
            else -> CredentialsForm(ask, isSaving, problem, onSubmit = { onSubmit(ask.spec.filled(it, choices, sawSteps)) }, onBack = { page -= 1 })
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
        val value = spec.valueOf(field, choices)
        val chosen = field.options.firstOrNull { it.value == value }?.label ?: stringResource(R.string.add_source_choose_one)
        RowGroup {
            row { GroupedContent { GroupedMenu(field.label, chosen, field.options.map { it.value to it.label }) { onChoose(field.name, it) } } }
        }
    }
    // The instructions are followed on this page.
    step.url?.takeIf(SignInAddress::isWebPage)?.let { url ->
        GroupedSecondaryButton(stringResource(R.string.add_source_creds_open_page)) { browser.openWebPage(url) }
    }
    GuideText(spec.bodyOf(step, choices))
    AccessPrimaryButton(stringResource(R.string.add_source_continue), enabled = true, onClick = onNext)
    SetupQuietButton(stringResource(R.string.add_source_back), onClick = onBack)
}

/** The text of a step. What it has the person enter elsewhere is written as code, and can be copied. */
@Composable
private fun GuideText(body: String) = remember(body) { guideParts(body) }.forEach { part ->
    when (part) {
        is GuidePart.Prose -> MarkdownText(part.text, color = OmTheme.colors.textPrimary, style = SetupBody, copyableCode = true)
        is GuidePart.Values -> RowGroup { part.values.forEach { value -> row { GuideValueRow(value) } } }
    }
}

@Composable
private fun GuideValueRow(value: GuidePart.Value) {
    val c = OmTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = OmSpacing.lg, end = OmSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Column(Modifier.weight(1f).padding(vertical = OmSpacing.sm)) {
            value.label?.let { Text(it, style = SetupSmall, color = c.textSecondary) }
            SelectionContainer { Text(value.text, style = SetupBody, fontFamily = FontFamily.Monospace, color = c.textPrimary) }
        }
        CopyButton(value.text)
    }
}

/** A stretch of a guide's step: running text, or values that each stand on a line of their own. */
internal sealed interface GuidePart {
    data class Prose(val text: String) : GuidePart

    data class Values(val values: List<Value>) : GuidePart

    data class Value(val text: String, val label: String? = null)
}

private val VALUE_LINE = Regex("""\s*(?:[•*-]\s+)?(?:([^`]{1,40}):\s*)?`([^`]+)`\s*""")

internal fun guideParts(body: String): List<GuidePart> {
    val parts = mutableListOf<GuidePart>()
    val prose = mutableListOf<String>()
    fun endProse() {
        prose.joinToString("\n").trim('\n').takeIf { it.isNotBlank() }?.let { parts += GuidePart.Prose(it) }
        prose.clear()
    }
    for (line in body.lines()) {
        val (label, text) = VALUE_LINE.matchEntire(line)?.destructured ?: run {
            prose += line
            null
        } ?: continue
        endProse()
        val value = GuidePart.Value(text, label.replace("**", "").ifEmpty { null })
        val last = parts.lastOrNull() as? GuidePart.Values
        if (last == null) parts += GuidePart.Values(listOf(value)) else parts[parts.lastIndex] = GuidePart.Values(last.values + value)
    }
    endProse()
    return parts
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
