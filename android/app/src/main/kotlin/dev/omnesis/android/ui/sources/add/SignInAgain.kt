// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.SourceRecord
import dev.omnesis.android.transport.sourcesetup.ListedSource
import dev.omnesis.android.transport.sourcesetup.SourceOffer
import dev.omnesis.android.transport.sourcesetup.WidgetOrigins
import dev.omnesis.android.ui.access.AccessFullscreenDialog
import dev.omnesis.android.ui.access.AccessPrimaryButton
import dev.omnesis.android.ui.access.AccessSecondaryButton
import javax.inject.Inject
import kotlinx.coroutines.launch

/** The sources that take part in what needs attention: the ones being collected. */
internal fun List<SourceRecord>.listed(): List<ListedSource> = filter { it.enabled && !it.archived }.map {
    ListedSource(it.id, it.type, it.accountId, it.deviceId, it.enabled, it.members, it.multiDeviceMode ?: "exclusive")
}

/** How sources and devices are called where something needs attention. */
data class AttentionNames(val sources: Map<String, String> = emptyMap(), val devices: Map<String, String> = emptyMap()) {
    fun device(id: String): String = devices[id]?.takeIf { it.isNotBlank() } ?: id.take(8)

    fun sources(ids: List<String>): String = ids.joinToString(", ") { sources[it] ?: it }
}

/** Signing in again to an account from any screen that shows it needs it. */
@HiltViewModel
class SignInAgainViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    var flow by mutableStateOf<SignInAgainFlow?>(null)
        private set

    /** The names of the sources the open sign-in feeds. */
    var sourceNames by mutableStateOf("")
        private set

    /** What the connected computers offer; empty until it has been read. */
    var offers by mutableStateOf<List<SourceOffer>>(emptyList())
        private set

    val widgetHost: WidgetHost? get() = session.widgetHost()

    fun loadOffers() {
        if (offers.isNotEmpty()) return
        viewModelScope.launch { offers = runCatching { session.sourceSetup().sourceOffers() }.getOrDefault(emptyList()) }
    }

    fun open(group: SignInAgainGroup, names: AttentionNames, onChange: () -> Unit) {
        if (flow != null) return
        sourceNames = names.sources(group.sourceIds)
        flow = SignInAgainFlow(group, names.device(group.deviceId), session.sourceSetup(), viewModelScope, session.afterScreen(), onChange)
            .also { it.start() }
    }

    fun close() {
        flow?.leave()
        flow = null
    }

    override fun onCleared() = close()
}

/** The sign-in [vm] has open, over whatever screen asked for it. */
@Composable
internal fun SignInAgainHost(vm: SignInAgainViewModel) {
    val flow = vm.flow ?: return
    AccessFullscreenDialog(onDismissRequest = vm::close) {
        SignInAgainContent(flow, vm.sourceNames, vm.widgetHost, onClose = vm::close)
    }
}

/** Signs in again to an account that lapsed, on the computer that uses it. */
@Composable
internal fun SignInAgainContent(flow: SignInAgainFlow, sourceNames: String, widgetHost: WidgetHost?, onClose: () -> Unit) {
    val providerName = flow.offer?.provider?.name ?: flow.group.providerType.capitalizedFirst()
    AddSourceFrame(providerName, onClose) {
        SetupPage {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(flow.group.accountId, style = SetupBody, fontWeight = FontWeight.Medium, color = OmTheme.colors.textPrimary)
                SetupLead(stringResource(R.string.add_source_sign_in_on, flow.deviceName))
                if (sourceNames.isNotEmpty()) SetupLead(stringResource(R.string.add_source_affects, sourceNames))
            }
            SignInAgainStage(flow, providerName, widgetHost, onClose)
        }
    }
}

@Composable
private fun SignInAgainStage(flow: SignInAgainFlow, providerName: String, widgetHost: WidgetHost?, onClose: () -> Unit) {
    when (val stage = flow.stage) {
        is SignInAgainFlow.Stage.Working -> SetupWorking(stage.text.text())
        SignInAgainFlow.Stage.Offline -> {
            SetupNote(NoteTone.WARNING, text = stringResource(R.string.add_source_collector_offline))
            RetryButton(flow)
        }
        is SignInAgainFlow.Stage.Credentials ->
            CredentialsWizard(stage.ask, flow.isSavingCredentials, flow.credentialsProblem, onSubmit = flow::submitCredentials)
        is SignInAgainFlow.Stage.SigningIn -> SignInStepContent(
            stage.signIn, providerName, flow.deviceName, flow.offer?.widgetOrigins ?: WidgetOrigins(), widgetHost,
        )
        is SignInAgainFlow.Stage.SignInFailed ->
            SignInFailedContent(stage.problem, stage.problem.areCredentialsRejected && flow.offer?.credentials != null, flow)
        is SignInAgainFlow.Stage.WrongAccount -> {
            SetupNote(
                NoteTone.DANGER,
                title = stringResource(R.string.add_source_wrong_account_title),
                text = stringResource(R.string.add_source_wrong_account, stage.account, flow.group.accountId),
            )
            RetryButton(flow)
        }
        is SignInAgainFlow.Stage.Done -> {
            SetupNote(
                NoteTone.SUCCESS,
                title = stringResource(R.string.add_source_renewed_title, providerName),
                text = stringResource(R.string.add_source_renewed_tail),
            )
            SignInAftermath(stage.record.notices, stage.record.accessEndsAt)
            AccessPrimaryButton(stringResource(R.string.add_source_done), enabled = true, onClick = onClose)
        }
        is SignInAgainFlow.Stage.Failed -> {
            SetupNote(NoteTone.DANGER, text = stage.text.text())
            RetryButton(flow)
        }
    }
}

@Composable
private fun RetryButton(flow: SignInAgainFlow) {
    AccessPrimaryButton(stringResource(R.string.add_source_try_again), enabled = true, onClick = flow::retrySignIn)
}

/** The sources that wait for the person, with the way to sign in again to each. */
@Composable
internal fun SourceAttentionHost(attention: SourceAttention, names: AttentionNames, vm: SignInAgainViewModel, onChange: () -> Unit) {
    val hasSignIns = attention.lapsed.isNotEmpty() || attention.expiring.isNotEmpty()
    LaunchedEffect(hasSignIns) { if (hasSignIns) vm.loadOffers() }
    SourceAttentionSection(attention, names, vm.offers.associate { it.provider.id to it.provider.name }) { vm.open(it, names, onChange) }
    SignInAgainHost(vm)
}

/**
 * What waits for the person: a sign-in to renew, or a permission to give on a computer. Each shows its title alone
 * until it is opened, so the sources stay in view beneath several of them. [startOpen] opens them all from the start.
 */
@Composable
internal fun SourceAttentionSection(
    attention: SourceAttention,
    names: AttentionNames,
    /** Each provider's own name, once the catalogue has been read. */
    providerNames: Map<String, String>,
    startOpen: Boolean = false,
    onSignIn: (SignInAgainGroup) -> Unit,
) {
    if (attention.isEmpty) return
    val locale = LocalContext.current.resources.configuration.locales[0]
    fun provider(group: SignInAgainGroup) = providerNames[group.providerType] ?: group.providerType.capitalizedFirst()
    Column(
        Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg).padding(top = OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        attention.lapsed.forEach { group ->
            SignInCard(
                group, NoteTone.DANGER, stringResource(R.string.add_source_needs_reauth, provider(group)),
                stringResource(R.string.add_source_affects, names.sources(group.sourceIds)), names, startOpen, onSignIn,
            )
        }
        attention.expiring.forEach { group ->
            SignInCard(
                group, NoteTone.WARNING, stringResource(R.string.add_source_expires_soon, provider(group)),
                group.expiresAt?.let { stringResource(R.string.add_source_expires_on, SourceMoment.day(it, locale)) }, names, startOpen, onSignIn,
            )
        }
        attention.remediations.forEach { RemediationCard(it, names, startOpen) }
    }
}

@Composable
private fun SignInCard(
    group: SignInAgainGroup,
    tone: NoteTone,
    title: String,
    detail: String?,
    names: AttentionNames,
    startsOpen: Boolean,
    onSignIn: (SignInAgainGroup) -> Unit,
) {
    val c = OmTheme.colors
    val where = "${group.accountId} · ${names.device(group.deviceId)}"
    AttentionNotice(group.signInKey, tone, title, startsOpen) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(where, style = SetupBody, color = c.textSecondary)
            detail?.let { Text(it, style = SetupSmall, color = c.textSecondary) }
        }
        AccessSecondaryButton(stringResource(R.string.add_source_sign_in_again)) { onSignIn(group) }
    }
}

/** One thing that waits for the person: its title, and what to do about it once opened. */
@Composable
private fun AttentionNotice(id: String, tone: NoteTone, title: String, startsOpen: Boolean, content: @Composable ColumnScope.() -> Unit) {
    val c = OmTheme.colors
    val tint = tone.color(c)
    var open by rememberSaveable(id) { mutableStateOf(startsOpen) }
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(OmRadius.large)).background(tint.copy(alpha = 0.1f)).animateContentSize()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button) { open = !open }
                .semantics { if (open) collapse { open = false; true } else expand { open = true; true } }
                .heightIn(min = 48.dp)
                .padding(horizontal = OmSpacing.md, vertical = OmSpacing.sm),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(tone.icon, contentDescription = null, tint = tint, modifier = Modifier.size(18.dp))
            Text(
                title, style = SetupBody, fontWeight = FontWeight.SemiBold, color = c.textPrimary,
                maxLines = if (open) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
            )
            Icon(if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, contentDescription = null, tint = c.textMuted)
        }
        if (open) {
            Column(
                Modifier.fillMaxWidth().padding(start = OmSpacing.md, end = OmSpacing.md, bottom = OmSpacing.md),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
                content = content,
            )
        }
    }
}

/** A fix to carry out on one computer, in the source's own steps. */
@Composable
private fun RemediationCard(group: RemediationGroup, names: AttentionNames, startsOpen: Boolean) {
    val c = OmTheme.colors
    val fix = group.remediation
    val device = group.deviceId?.let(names::device) ?: stringResource(R.string.add_source_its_collector)
    val steps = fix.steps + if (fix.restartRequired) listOf(stringResource(R.string.add_source_restart_collector)) else emptyList()
    AttentionNotice("${group.deviceId} ${fix.summary}", NoteTone.WARNING, stringResource(R.string.add_source_remedy_on, fix.summary, device), startsOpen) {
        Text(stringResource(R.string.add_source_affects, names.sources(group.sourceIds)), style = SetupSmall, color = c.textSecondary)
        steps.forEachIndexed { index, step ->
            val number = "${index + 1}."
            Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                Text(number, style = SetupSmall, color = c.textSecondary)
                MarkdownText(step, color = c.textSecondary, style = SetupSmall)
            }
        }
        fix.executable?.let { path ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(stringResource(R.string.add_source_executable_label), style = SetupSmall, fontWeight = FontWeight.Medium, color = c.textPrimary)
                SelectionContainer { Text(path, style = SetupSmall, fontFamily = FontFamily.Monospace, color = c.textPrimary) }
                Text(stringResource(R.string.add_source_executable_title), style = SetupSmall, color = c.textSecondary)
            }
        }
    }
}

@Preview(name = "Sources needing a sign-in · dark")
@Composable
private fun SourceAttentionPreview() {
    val group = SignInAgainGroup("example", "maya@example.com", "dev-studio", listOf("example-mail:maya@example.com"), "example-mail")
    val names = AttentionNames(mapOf("example-mail:maya@example.com" to "Example Mail"), mapOf("dev-studio" to "Studio desktop"))
    OmnesisTheme(darkTheme = true) {
        SourceAttentionSection(SourceAttention(lapsed = listOf(group)), names, mapOf("example" to "Example")) {}
    }
}
