// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.SHARED_SETTINGS_SCOPE
import dev.omnesis.android.transport.sourcesetup.HostDevice
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SignInRecord
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.SourceSetupGuide
import dev.omnesis.android.ui.access.AccessPrimaryButton
import dev.omnesis.android.ui.common.GroupedSecondaryButton
import dev.omnesis.android.ui.common.NoteTone
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.sources.DeviceChoice
import dev.omnesis.android.ui.sources.HostChange
import dev.omnesis.android.ui.sources.HostChangeSheet
import dev.omnesis.android.ui.sources.SettingFieldRow
import dev.omnesis.android.ui.sources.SourceAdminUi

/** Adding one source, step by step. */
@Composable
internal fun AddSourceFlowContent(
    flow: AddSourceFlow,
    widgetHost: WidgetHost?,
    /** Back to where the setup was opened from. */
    onLeave: () -> Unit,
    /** On to the whole catalogue; null where the setup was not opened from it. */
    onAddAnother: (() -> Unit)?,
    /** Leaves for the list of sources. */
    onDone: () -> Unit,
    onOpenSource: (String) -> Unit,
    onPair: () -> Unit,
) {
    SetupPage {
        when {
            flow.introducesSource -> Introduction(flow.offer)
            // A sign-in has a title of its own.
            flow.stage !is AddSourceFlow.Stage.SigningIn -> SourceHeading(flow.offer, flow.offer.name)
        }
        when (val stage = flow.stage) {
            is AddSourceFlow.Stage.Working -> SetupWorking(stage.text.text())
            is AddSourceFlow.Stage.Guide -> SetupGuide(stage.guide, onPair)
            is AddSourceFlow.Stage.PickComputer -> {
                stage.problem?.let { SetupNote(NoteTone.DANGER, text = it.text()) }
                SetupQuestion(stringResource(R.string.add_source_pick_computer, flow.offer.name))
                RowGroup { stage.hosts.forEach { host -> link(host.name, icon = Icons.Outlined.Computer) { flow.use(host) } } }
            }
            is AddSourceFlow.Stage.Join -> JoinStage(flow, stage)
            is AddSourceFlow.Stage.Configure -> {
                SetupQuestion(stringResource(R.string.add_source_member_configure_hint, flow.offer.name))
                ConfigureRows(flow, stage.source, stage.members)
            }
            is AddSourceFlow.Stage.Enable -> {
                SetupQuestion(stringResource(R.string.add_source_enable_mode_hint, flow.offer.name))
                AccessPrimaryButton(stringResource(R.string.add_source_enable_mode_btn), enabled = true) { flow.enable(stage.source, stage.mode) }
            }
            is AddSourceFlow.Stage.Exclusive -> ExclusiveStage(flow, stage, onOpenSource)
            is AddSourceFlow.Stage.Paused -> {
                SetupNote(
                    NoteTone.INFO,
                    title = stringResource(R.string.add_source_paused_banner, flow.offer.name, stage.hostName),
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
                SignInStepContent(stage.signIn, flow.offer, flow.offer.name, flow.offer.provider.name, flow.device?.name, widgetHost)
                SetupQuietButton(stringResource(R.string.add_source_cancel), color = OmTheme.colors.textSecondary, onClick = onLeave)
            }
            is AddSourceFlow.Stage.SignInFailed ->
                SignInFailedContent(stage.problem, stage.problem.areCredentialsRejected && flow.offer.credentials != null, flow)
            is AddSourceFlow.Stage.Done -> ReportStage(stage.report, onAddAnother = onAddAnother, onDone = onDone)
            is AddSourceFlow.Stage.Notice -> Closing(NoteTone.INFO, stage.text, onLeave)
            AddSourceFlow.Stage.NoComputer -> Closing(NoteTone.INFO, words(R.string.add_source_no_host, flow.offer.name), onLeave)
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

/** What the source is. */
@Composable
private fun Introduction(offer: SourceOffer) {
    val c = OmTheme.colors
    Row(Modifier.padding(bottom = OmSpacing.sm), horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        OfferIcon(offer, size = 36.dp)
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                offer.name,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
                modifier = Modifier.semantics { heading() },
            )
            if (offer.summary.isNotEmpty()) SetupLead(offer.summary)
            if (offer.experimental) Text(stringResource(R.string.add_source_experimental), style = SetupSmall, color = c.textMuted)
        }
    }
}

@Composable
private fun Closing(tone: NoteTone, text: Words, onLeave: () -> Unit) {
    SetupNote(tone, text = text.text())
    GroupedSecondaryButton(stringResource(R.string.add_source_back), onClick = onLeave)
}

@Composable
private fun JoinStage(flow: AddSourceFlow, stage: AddSourceFlow.Stage.Join) {
    val source = stage.source
    SetupQuestion(stringResource(R.string.add_source_join_hint, flow.offer.name, stage.hostName))
    RowGroup { stage.candidates.forEach { device -> link(device.name, icon = deviceIcon(device.kind)) { flow.join(source, device) } } }
    if (stage.members.isNotEmpty()) ConfigureRows(flow, source, stage.members, stringResource(R.string.add_source_or_update_member))
}

@Composable
private fun ConfigureRows(flow: AddSourceFlow, source: ListedSource, members: List<HostDevice>, title: String? = null) = RowGroup(header = title) {
    members.forEach { device ->
        link(text(R.string.add_source_configure_name, device.name), icon = deviceIcon(device.kind)) { flow.configure(source, device) }
    }
}

/** A source one computer already reads, of a kind only one can: let another computer take it over, or open it. */
@Composable
private fun ExclusiveStage(flow: AddSourceFlow, stage: AddSourceFlow.Stage.Exclusive, onOpenSource: (String) -> Unit) {
    var moving by remember { mutableStateOf(false) }
    stage.problem?.let { SetupNote(NoteTone.DANGER, text = it.text()) }
    SetupQuestion(stringResource(R.string.add_source_exclusive_banner, flow.offer.name, stage.hostName))
    AccessPrimaryButton(stringResource(R.string.add_source_move_instead), enabled = true) { moving = true }
    GroupedSecondaryButton(stringResource(R.string.add_source_open_source)) { onOpenSource(stage.source.id) }
    if (moving) {
        HostChangeSheet(
            HostChange.Move,
            flow.offer.name,
            SourceAdminUi(
                members = listOf(DeviceChoice(stage.source.deviceId, stage.hostName)),
                move = stage.candidates.map { DeviceChoice(it.id, it.name) },
            ),
            onConfirm = { picked ->
                moving = false
                stage.candidates.firstOrNull { it.id == picked.id }?.let { flow.move(stage.source, it) }
            },
            onDismiss = { moving = false },
        )
    }
}

/** The values a source needs, and the settings that may be chosen with them. */
@Composable
private fun FormStage(flow: AddSourceFlow) {
    val form = flow.form
    var showsSettings by rememberSaveable { mutableStateOf(false) }
    RowGroup {
        form.fields.forEach { field ->
            row { SetupFormField(field, form.values[field.name].orEmpty(), form.problems[field.name]?.text()) { flow.editValue(field.name, it) } }
        }
    }
    if (form.settings.isNotEmpty()) {
        LaunchedEffect(form.problems) { if (form.settings.any { it.name in form.problems }) showsSettings = true }
        SetupFold(stringResource(R.string.add_source_more_settings), showsSettings, { showsSettings = !showsSettings }) {
            RowGroup(footer = stringResource(R.string.add_source_more_settings_hint)) {
                form.settings.forEach { field ->
                    row {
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
    var ticked by remember { mutableStateOf(offer.fresh.toSet()) }
    val count = offer.fresh.size
    SetupQuestion(
        when {
            offer.isFromSignIn -> stringResource(R.string.add_source_sign_in_covers, count.toString(), flow.offer.name)
            count == 1 -> stringResource(R.string.add_source_found_one)
            else -> stringResource(R.string.add_source_found_many, count.toString())
        },
    )
    RowGroup {
        offer.fresh.forEach { account ->
            toggle(account, checked = account in ticked) { ticked = if (it) ticked + account else ticked - account }
        }
    }
    if (offer.alreadyAdded.isNotEmpty()) SetupLead(stringResource(R.string.add_source_already_list, offer.alreadyAdded.joinToString(", ")))
    AccessPrimaryButton(stringResource(R.string.add_source_continue), enabled = ticked.isNotEmpty()) { flow.add(offer.fresh.filter { it in ticked }) }
    if (flow.offer.hasAuthFlow) {
        GroupedSecondaryButton(stringResource(R.string.add_source_connect_different, flow.offer.name), onClick = flow::connectDifferentAccount)
    }
}

/** What came of it, one line for every source. */
@Composable
private fun ReportStage(report: AddSourceReport, onAddAnother: (() -> Unit)?, onDone: () -> Unit) {
    report.lines.forEach { SetupNote(if (it.isRefusal) NoteTone.WARNING else NoteTone.SUCCESS, title = it.title.text(), text = it.detail?.text()) }
    SignInAftermath(report.notices, report.accessEndsAt)
    AccessPrimaryButton(stringResource(R.string.add_source_done), enabled = true, onClick = onDone)
    onAddAnother?.let { GroupedSecondaryButton(stringResource(R.string.add_source_add_another), onClick = it) }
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
    SetupQuestion(guide.title)
    guide.paragraphs.forEach { SetupHeading(null, it) }
    guide.links.forEach { link -> GroupedSecondaryButton(link.label) { browser.openWebPage(link.url) } }
    guide.note?.let { SetupNote(NoteTone.INFO, text = it) }
    guide.pairing?.let { AccessPrimaryButton(it.label, enabled = true, onClick = onPair) }
}
