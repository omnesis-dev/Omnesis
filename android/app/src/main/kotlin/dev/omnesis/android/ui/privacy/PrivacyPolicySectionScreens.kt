// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Column as PolicyColumn
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Decision
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Row as PolicyRow
import dev.omnesis.android.ui.privacy.PrivacyPolicySections.Section
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone

/** The kinds of information with what may leave of each, then the sections written in words. */
@Composable
internal fun PolicySectionGroups(
    policy: PrivacyPolicySections,
    write: (String) -> Unit,
    openRule: (PolicyRow) -> Unit,
    openSection: (Section) -> Unit,
) {
    if (!policy.credentialsAgree) CredentialsDisagree(policy, write)
    GroupedSection(stringResource(R.string.policy_rules_title)) {
        policy.rows.orEmpty().forEach { row ->
            val answers = PolicyColumn.entries.map { "${stringResource(it.title)}: ${stringResource(row[it].title)}" }
            GroupedRow(
                row.label, answers.joinToString("\n"), opensPage = true,
                modifier = Modifier.testTag("policy.rule.${row.label}"), onClick = { openRule(row) },
            )
        }
    }
    val written = policy.sections.filterNot { it.isTable }
    if (written.isNotEmpty()) GroupedSection(stringResource(R.string.policy_written_rules)) {
        written.forEach { section ->
            GroupedRow(
                section.displayTitle(), opensPage = true,
                extra = section.preview.takeIf { it.isNotEmpty() }?.let { preview -> { SectionPreview(preview) } },
                modifier = Modifier.testTag("policy.section.${section.start}"), onClick = { openSection(section) },
            )
        }
    }
}

@Composable
private fun SectionPreview(text: String) =
    Text(text, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary, maxLines = 2, overflow = TextOverflow.Ellipsis)

@Composable
internal fun Section.displayTitle(): String =
    title?.takeIf { it.isNotEmpty() } ?: stringResource(if (start == 0) R.string.policy_introduction else R.string.policy_more_text)

@Composable
private fun CredentialsDisagree(policy: PrivacyPolicySections, write: (String) -> Unit) {
    val aligned = remember(policy) { policy.settingCredentialApproval(policy.asksForCredentials) }
    GroupedSection {
        NoteRow(stringResource(R.string.policy_credentials_disagree) + " " + credentialStanding(policy.asksForCredentials), Tone.WARNING)
        if (aligned != null) ActionRow(stringResource(R.string.policy_credentials_align)) { write(aligned) }
        else NoteRow(stringResource(R.string.policy_credentials_cannot_align))
    }
}

/** What saving would change about credentials, and whether the new text contradicts itself about them. */
@Composable
internal fun PolicyCredentialReview(before: String, after: String) {
    val policy = remember(after) { PrivacyPolicySections(after) }
    val asks = policy.asksForCredentials
    val notes = listOfNotNull(
        credentialConsequence(asks).takeIf { PrivacyPolicySections.asksForCredentials(before) != asks },
        (stringResource(R.string.policy_credentials_disagree) + " " + credentialStanding(asks)).takeIf { !policy.credentialsAgree },
    )
    if (notes.isNotEmpty()) GroupedSection { notes.forEach { NoteRow(it, Tone.WARNING) } }
}

/** What may leave of one kind of information. Each choice goes into the draft at once. */
@Composable
internal fun PolicyRulePage(text: String, label: String, write: (String) -> Unit, back: () -> Unit) {
    val policy = remember(text) { PrivacyPolicySections(text) }
    // The policy that says so, waiting for the owner's answer, and whether it asks about credentials.
    var question by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var cannotAlign by remember { mutableStateOf(false) }
    BackHandler(onBack = back)
    fun choose(row: PolicyRow, column: PolicyColumn, decision: Decision) {
        cannotAlign = false
        if (row[column] == decision) return
        if (row.isCredentials && column == PolicyColumn.EXACT) {
            val asks = decision == Decision.APPROVE
            val together = policy.settingCredentialApproval(asks)
            question = together?.let { asks to it }
            cannotAlign = together == null
        } else {
            policy.setting(row.label, column, decision)?.let(write)
        }
    }
    val row = policy.rows?.firstOrNull { it.label == label }
    // The policy was read again and no longer has this rule.
    LaunchedEffect(row == null) { if (row == null) back() }
    GatewaySettingsPage(stringResource(R.string.policy_rules_title), back) {
        PageHeader(label, detail = if (row?.isCredentials == true) credentialStanding(policy.asksForCredentials) else null)
        if (cannotAlign) GroupedSection { NoteRow(stringResource(R.string.policy_credentials_cannot_align), Tone.DANGER) }
        if (row != null) PolicyColumn.entries.forEach { column ->
            GroupedSection(stringResource(column.title), stringResource(column.note)) {
                policy.choices(row, column).forEach { decision ->
                    PickRow(
                        stringResource(decision.title), row[column] == decision, caption = stringResource(decision.note),
                        modifier = Modifier.testTag("policy.${column.key}.${decision.key}"),
                    ) { choose(row, column, decision) }
                }
            }
        }
    }
    question?.let { (asks, together) ->
        Confirm(
            credentialQuestion(asks), credentialConsequence(asks) + " " + stringResource(R.string.policy_credentials_together),
            credentialAction(asks), danger = false, onDismiss = { question = null }, onConfirm = { write(together) },
        )
    }
}

/** A section as it was opened, kept through a change of the screen. */
internal val PolicySectionSaver = listSaver<Section?, Any>(
    save = { section -> section?.run { listOf(title.orEmpty(), preview, start, bodyEnd, end, text) }.orEmpty() },
    restore = { saved ->
        if (saved.isEmpty()) null
        else Section(false, (saved[0] as String).ifEmpty { null }, saved[1] as String, saved[2] as Int, saved[3] as Int, saved[4] as Int, saved[5] as String)
    },
)

/** The words of one section, as it was opened. Done puts them in the draft; going back leaves the section as it was. */
@Composable
internal fun PolicySectionPage(text: String, section: Section, write: (String) -> Unit, back: () -> Unit) {
    var typed by rememberSaveable { mutableStateOf(section.body) }
    var question by remember { mutableStateOf<PolicySectionEdit?>(null) }
    var discarding by remember { mutableStateOf(false) }
    var moved by rememberSaveable { mutableStateOf(false) }
    val changed = typed != section.body
    fun leave() {
        if (changed) discarding = true else back()
    }
    fun keep(next: String) {
        write(next)
        back()
    }
    BackHandler(onBack = ::leave)
    fun finish() {
        if (!changed) return back()
        val edit = editPolicySection(text, section, typed)
        when {
            edit == null -> moved = true
            edit.asks == null -> keep(edit.text)
            else -> question = edit
        }
    }
    val title = section.displayTitle()
    GatewaySettingsScaffold(
        title, ::leave, actions = { PolicyBarAction(stringResource(R.string.access_action_done), onClick = ::finish) },
    ) { modifier ->
        Column(modifier.padding(OmSpacing.lg), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            if (moved) Note(stringResource(R.string.policy_section_moved), Tone.WARNING)
            else section.credentialNote?.let { Note(stringResource(it)) }
            PolicyTextField(typed, { typed = it }, title, "policy.section.text", Modifier.weight(1f))
        }
    }
    question?.let { edit ->
        val asks = edit.asks == true
        val line = if (asks) R.string.policy_credentials_line_added else R.string.policy_credentials_line_gone
        val sentences = listOfNotNull(
            stringResource(line), credentialConsequence(asks),
            if (edit.together == null) null else stringResource(R.string.policy_credentials_together),
        )
        Confirm(
            credentialQuestion(asks), sentences.joinToString(" "), credentialAction(asks), danger = false,
            dismiss = stringResource(R.string.policy_keep_editing), onDismiss = { question = null }, onConfirm = { keep(edit.together ?: edit.text) },
        )
    }
    if (discarding) Confirm(
        stringResource(R.string.policy_discard_title), "", stringResource(R.string.policy_discard),
        dismiss = stringResource(R.string.policy_keep_editing), onDismiss = { discarding = false }, onConfirm = back,
    )
}

/** The field a policy's words are written in, filling what is left of the page. */
@Composable
internal fun PolicyTextField(text: String, onChange: (String) -> Unit, label: String, tag: String, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    Box(modifier.fillMaxWidth().clip(RoundedCornerShape(OmRadius.large)).background(c.bgSecondary)) {
        BasicTextField(
            value = text,
            onValueChange = onChange,
            textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace, color = c.textPrimary),
            cursorBrush = SolidColor(c.accent),
            modifier = Modifier.fillMaxSize().padding(OmSpacing.lg).semantics { contentDescription = label }.testTag(tag),
        )
    }
}

// How the parts of a policy are said to its owner.

private val PolicyColumn.title: Int
    get() = when (this) {
        PolicyColumn.EXISTENCE -> R.string.policy_existence
        PolicyColumn.SUMMARY -> R.string.policy_summary
        PolicyColumn.EXACT -> R.string.policy_exact
    }

private val PolicyColumn.note: Int
    get() = when (this) {
        PolicyColumn.EXISTENCE -> R.string.policy_existence_note
        PolicyColumn.SUMMARY -> R.string.policy_summary_note
        PolicyColumn.EXACT -> R.string.policy_exact_note
    }

private val Decision.title: Int
    get() = when (this) {
        Decision.ALLOW -> R.string.policy_allow
        Decision.REDUCE -> R.string.policy_reduce
        Decision.APPROVE -> R.string.policy_approve
        Decision.DENY -> R.string.policy_deny
    }

private val Decision.note: Int
    get() = when (this) {
        Decision.ALLOW -> R.string.policy_allow_note
        Decision.REDUCE -> R.string.policy_reduce_note
        Decision.APPROVE -> R.string.policy_approve_note
        Decision.DENY -> R.string.policy_deny_note
    }

/** What the owner should know about credentials before changing these words. */
private val Section.credentialNote: Int?
    get() = when {
        holdsCredentialClause -> R.string.policy_credentials_clause_note
        describesCredentials -> R.string.policy_credentials_sentence_note
        else -> null
    }

@Composable
private fun credentialStanding(asks: Boolean) =
    stringResource(if (asks) R.string.policy_credentials_held else R.string.policy_credentials_blocked)

@Composable
private fun credentialQuestion(asks: Boolean) =
    stringResource(if (asks) R.string.policy_credentials_ask_title else R.string.policy_credentials_block_title)

@Composable
private fun credentialConsequence(asks: Boolean) =
    stringResource(if (asks) R.string.policy_credentials_ask_body else R.string.policy_credentials_block_body)

@Composable
private fun credentialAction(asks: Boolean) =
    stringResource(if (asks) R.string.policy_credentials_ask else R.string.policy_credentials_block)
