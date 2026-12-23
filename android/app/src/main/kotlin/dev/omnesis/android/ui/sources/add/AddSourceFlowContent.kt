// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.SHARED_SETTINGS_SCOPE
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.SourceSetupGuide
import dev.omnesis.android.ui.access.AccessPrimaryButton
import dev.omnesis.android.ui.access.AccessSecondaryButton
import dev.omnesis.android.ui.sources.SettingFieldRow

/** Adding one source, step by step. */
@Composable
internal fun AddSourceFlowContent(
    flow: AddSourceFlow,
    widgetHost: WidgetHost?,
    /** Back to the catalogue. */
    onLeave: () -> Unit,
    /** Leaves for the list of sources. */
    onDone: () -> Unit,
    onOpenSource: (String) -> Unit,
    onPair: () -> Unit,
) {
    SetupPage {
        FlowHeader(flow.offer)
        when (val stage = flow.stage) {
            is AddSourceFlow.Stage.Working -> SetupWorking(stage.text.text())
            is AddSourceFlow.Stage.Guide -> SetupGuide(stage.guide, onPair)
            is AddSourceFlow.Stage.PickComputer -> {
                stage.problem?.let { SetupNote(NoteTone.DANGER, text = it.text()) }
                SetupLead(stringResource(R.string.add_source_pick_computer, flow.offer.name))
                stage.hosts.forEach { host -> SetupOptionRow(host.name) { flow.use(host) } }
            }
            is AddSourceFlow.Stage.Join -> JoinStage(flow, stage)
            is AddSourceFlow.Stage.Configure -> {
                SetupLead(stringResource(R.string.add_source_member_configure_hint, flow.offer.name))
                ConfigureRows(flow, stage.source, stage.members)
            }
            is AddSourceFlow.Stage.Enable -> {
                SetupLead(stringResource(R.string.add_source_enable_mode_hint, flow.offer.name, stage.mode))
                AccessPrimaryButton(stringResource(R.string.add_source_enable_mode_btn, stage.mode), enabled = true) { flow.enable(stage.source, stage.mode) }
            }
            is AddSourceFlow.Stage.Exclusive -> {
                SetupNote(NoteTone.INFO, text = stringResource(R.string.add_source_exclusive_banner, flow.offer.name, stage.source.id, stage.hostName))
                AccessSecondaryButton(stringResource(R.string.add_source_open_source)) { onOpenSource(stage.source.id) }
            }
            is AddSourceFlow.Stage.Paused -> {
                SetupNote(
                    NoteTone.INFO,
                    title = stringResource(R.string.add_source_paused_banner, flow.offer.name, stage.source.id, stage.hostName),
                    text = stringResource(R.string.add_source_paused_hint, stage.hostName),
                )
                AccessPrimaryButton(stringResource(R.string.add_source_resume), enabled = true) { flow.resume(stage.source, stage.hostName) }
            }
            AddSourceFlow.Stage.Form -> FormStage(flow)
            is AddSourceFlow.Stage.Choose -> key(stage.offer) { AccountChoice(flow, stage.offer) }
            is AddSourceFlow.Stage.Credentials -> CredentialsWizard(
                stage.ask, flow.isSavingCredentials, flow.credentialsProblem, onSubmit = flow::submitCredentials,
            )
            is AddSourceFlow.Stage.SigningIn -> {
                SignInStepContent(stage.signIn, flow.offer.provider.name, flow.device?.name, flow.offer.widgetOrigins, widgetHost)
                SetupQuietButton(stringResource(R.string.add_source_cancel), color = OmTheme.colors.danger, onClick = onLeave)
            }
            is AddSourceFlow.Stage.SignInFailed ->
                SignInFailedContent(stage.problem, stage.problem.areCredentialsRejected && flow.offer.credentials != null, flow)
            is AddSourceFlow.Stage.Done -> ReportStage(stage.report, onAddAnother = onLeave, onDone = onDone)
            is AddSourceFlow.Stage.Notice -> Closing(NoteTone.INFO, stage.text, onLeave)
            is AddSourceFlow.Stage.Failed -> Closing(NoteTone.DANGER, stage.text, onLeave)
        }
    }
}

/** One scrolling column of setup steps. */
@Composable
internal fun SetupPage(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.lg),
    ) { content() }
}

@Composable
private fun FlowHeader(offer: SourceOffer) {
    val c = OmTheme.colors
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        OfferIcon(offer, size = 36.dp)
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(offer.name, fontSize = 19.sp, fontWeight = FontWeight.SemiBold, color = c.textPrimary, modifier = Modifier.semantics { heading() })
            if (offer.summary.isNotEmpty()) SetupLead(offer.summary)
            if (offer.experimental) ExperimentalPill()
        }
    }
}

@Composable
private fun Closing(tone: NoteTone, text: Words, onLeave: () -> Unit) {
    SetupNote(tone, text = text.text())
    AccessSecondaryButton(stringResource(R.string.add_source_back), onClick = onLeave)
}

@Composable
private fun JoinStage(flow: AddSourceFlow, stage: AddSourceFlow.Stage.Join) {
    val source = stage.source
    SetupLead(stringResource(R.string.add_source_join_hint, flow.offer.name, source.id, stage.hostName, source.multiDeviceMode))
    stage.candidates.forEach { device ->
        SetupOptionRow(stringResource(R.string.add_source_join_from, device.name), deviceIcon(device.kind)) { flow.join(source, device) }
    }
    if (stage.members.isNotEmpty()) {
        SetupLead(stringResource(R.string.add_source_or_update_member))
        ConfigureRows(flow, source, stage.members)
    }
}

@Composable
private fun ConfigureRows(flow: AddSourceFlow, source: ListedSource, members: List<HostDevice>) {
    members.forEach { device ->
        SetupOptionRow(stringResource(R.string.add_source_configure_name, device.name), deviceIcon(device.kind)) { flow.configure(source, device) }
    }
}

/** The values a source needs, and the settings that may be chosen with them. */
@Composable
private fun FormStage(flow: AddSourceFlow) {
    val form = flow.form
    var showsSettings by rememberSaveable { mutableStateOf(false) }
    form.fields.forEach { field ->
        SetupFormField(field, form.values[field.name].orEmpty(), form.problems[field.name]?.text()) { flow.editValue(field.name, it) }
    }
    if (form.settings.isNotEmpty()) {
        LaunchedEffect(form.problems) { if (form.settings.any { it.name in form.problems }) showsSettings = true }
        SetupDisclosure(stringResource(R.string.add_source_more_settings), showsSettings, { showsSettings = !showsSettings }) {
            SetupLead(stringResource(R.string.add_source_more_settings_hint))
            form.settings.forEach { field ->
                SettingFieldRow(
                    field = field,
                    current = null,
                    scope = SHARED_SETTINGS_SCOPE,
                    draft = form.drafts[field.name],
                    problem = form.problems[field.name]?.text(),
                    enabled = !flow.isCheckingForm,
                    onInput = { flow.editSetting(field.name, it) },
                    onSetDraft = { flow.editSetting(field.name, it) },
                )
            }
        }
    }
    AccessPrimaryButton(
        stringResource(if (flow.isCheckingForm) R.string.add_source_checking else R.string.add_source_continue),
        enabled = !flow.isCheckingForm,
        onClick = flow::submitForm,
    )
}

/** The accounts that can be added, each ticked to begin with. */
@Composable
private fun AccountChoice(flow: AddSourceFlow, offer: AccountOffer) {
    val c = OmTheme.colors
    var ticked by remember { mutableStateOf(offer.fresh.toSet()) }
    val count = offer.fresh.size
    SetupLead(
        when {
            offer.isFromSignIn -> stringResource(R.string.add_source_sign_in_covers, count.toString(), flow.offer.name)
            count == 1 -> stringResource(R.string.add_source_found_one)
            else -> stringResource(R.string.add_source_found_many, count.toString())
        },
    )
    Column(Modifier.fillMaxWidth().background(c.bgSecondary, RoundedCornerShape(OmRadius.large))) {
        offer.fresh.forEachIndexed { index, account ->
            if (index > 0) HorizontalDivider(color = c.borderLight)
            Row(
                Modifier
                    .fillMaxWidth()
                    .toggleable(account in ticked, role = Role.Checkbox) { ticked = if (it) ticked + account else ticked - account }
                    .heightIn(min = 52.dp)
                    .padding(horizontal = OmSpacing.md),
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = account in ticked, onCheckedChange = null)
                Text(account, style = SetupBody, color = c.textPrimary)
            }
        }
    }
    if (offer.alreadyAdded.isNotEmpty()) SetupLead(stringResource(R.string.add_source_already_list, offer.alreadyAdded.joinToString(", ")))
    AccessPrimaryButton(stringResource(R.string.add_source_continue), enabled = ticked.isNotEmpty()) { flow.add(offer.fresh.filter { it in ticked }) }
    if (flow.offer.hasAuthFlow) {
        AccessSecondaryButton(stringResource(R.string.add_source_connect_different, flow.offer.name), onClick = flow::connectDifferentAccount)
    }
}

/** What came of it, one line for every source. */
@Composable
private fun ReportStage(report: AddSourceReport, onAddAnother: () -> Unit, onDone: () -> Unit) {
    report.lines.forEach { SetupNote(if (it.isRefusal) NoteTone.WARNING else NoteTone.SUCCESS, title = it.title.text(), text = it.detail?.text()) }
    SignInAftermath(report.notices, report.accessEndsAt)
    AccessPrimaryButton(stringResource(R.string.add_source_done), enabled = true, onClick = onDone)
    AccessSecondaryButton(stringResource(R.string.add_source_add_another), onClick = onAddAnother)
}

/** What the provider said once the sign-in was through. */
@Composable
internal fun SignInAftermath(notices: List<SignInRecord.Notice>, accessEndsAt: String?) {
    notices.forEach { SetupNote(NoteTone.WARNING, title = it.title, text = it.detail) }
    accessEndsAt?.let(SourceMoment::instant)?.let {
        SetupLead(stringResource(R.string.add_source_access_until, SourceMoment.day(it, LocalContext.current.resources.configuration.locales[0])))
    }
}

/** A source's own guide to setting up its companion app. */
@Composable
private fun SetupGuide(guide: SourceSetupGuide?, onPair: () -> Unit) {
    if (guide == null) {
        SetupNote(NoteTone.WARNING, title = stringResource(R.string.add_source_guide_title), text = stringResource(R.string.add_source_guide_unavailable))
        return
    }
    val browser = LocalUriHandler.current
    SetupHeading(guide.title)
    guide.paragraphs.forEach { SetupHeading(null, it) }
    guide.links.forEach { link -> AccessSecondaryButton(link.label) { browser.openWebPage(link.url) } }
    guide.note?.let { SetupNote(NoteTone.INFO, text = it) }
    guide.pairing?.let { AccessPrimaryButton(it.label, enabled = true, onClick = onPair) }
}
