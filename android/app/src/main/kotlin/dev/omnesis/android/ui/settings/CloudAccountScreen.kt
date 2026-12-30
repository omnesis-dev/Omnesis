// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_MANAGE
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_PROBLEMS_HELP
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_TURN_OFF_FOOTNOTE
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_UNLINK
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_UNLINKING
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_UNLINK_CONFIRM
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_UNLINK_TEXT
import dev.omnesis.android.pairing.CLOUD_ACCOUNT_UNLINK_TITLE
import dev.omnesis.android.pairing.CloudAccountPhase
import dev.omnesis.android.pairing.CloudAccountSettingsController
import dev.omnesis.android.pairing.cloudAccountAddressState
import dev.omnesis.android.pairing.cloudAccountChoosing
import dev.omnesis.android.pairing.cloudAccountConnectUrl
import dev.omnesis.android.pairing.cloudAccountDiagnostics
import dev.omnesis.android.pairing.cloudAccountElsewhere
import dev.omnesis.android.pairing.cloudAccountErrorText
import dev.omnesis.android.pairing.cloudAccountHints
import dev.omnesis.android.pairing.cloudAccountInvite
import dev.omnesis.android.pairing.cloudAccountLine
import dev.omnesis.android.pairing.cloudAccountLinked
import dev.omnesis.android.pairing.cloudAccountOffersCreate
import dev.omnesis.android.pairing.cloudAccountPageUrl
import dev.omnesis.android.pairing.cloudAccountPollMillis
import dev.omnesis.android.pairing.cloudAccountProblems
import dev.omnesis.android.pairing.cloudAccountProblemsTitle
import dev.omnesis.android.pairing.cloudAccountShown
import dev.omnesis.android.pairing.cloudAccountTroubled
import dev.omnesis.android.pairing.cloudAccountUsesAccount
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.CloudRelayManaging
import dev.omnesis.android.transport.dto.CloudRelayStatus
import dev.omnesis.android.transport.dto.DeviceEnrollmentSettings
import dev.omnesis.android.transport.dto.RelaySignupAccess
import dev.omnesis.android.transport.settings.PhoneRoute
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedConfirmButton
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSecondaryButton
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.common.SheetConfirm
import dev.omnesis.android.ui.settings.gateway.CodeRow
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.GroupedColumn
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.phoneRouteWarning
import java.text.DateFormat
import java.util.Date
import java.util.TimeZone
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Opens [url] in a Custom Tab, so a sign-in stays visibly attached to the app and Back returns
 * here. The session extra is the whole Custom Tabs contract a caller without a warmed-up
 * session needs; a browser that does not offer Custom Tabs opens the address as a normal tab.
 */
internal fun openInCustomTab(context: Context, url: String): Boolean {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        .putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
    return runCatching { context.startActivity(intent) }.isSuccess
}

@HiltViewModel
class CloudAccountViewModel @Inject constructor(
    private val session: SessionManager,
) : ViewModel() {
    private val controller = CloudAccountSettingsController()
    val state = controller.state
    private var polling: Job? = null

    private fun client(): CloudRelayManaging? = session.session?.admin

    /**
     * Re-reads the status for as long as the screen is in front. A sign-in finishes on the
     * relay's page, so the gateway's status is the only thing that says it did.
     */
    fun startPolling() {
        polling?.cancel()
        polling = viewModelScope.launch {
            while (true) {
                client()?.let { controller.refresh(it) }
                delay(cloudAccountPollMillis(state.value.status))
            }
        }
    }

    fun stopPolling() {
        polling?.cancel()
        polling = null
    }

    fun refresh() = act { controller.refresh(it) }
    fun connect(intent: String, invite: String?) = act { controller.connect(it, intent, invite) }

    /** Where this phone reaches the gateway, to warn before a change that ends it. */
    val route: PhoneRoute get() = PhoneRoute(session.session?.pairing?.url)

    fun cancelConnect() = act { controller.cancelConnect(it) }
    fun run(operation: String) = act { controller.run(it, operation) }
    fun setPolicy(policy: String) = act { controller.setPolicy(it, policy) }
    fun launched() = controller.launched()

    private fun act(block: suspend (CloudRelayManaging) -> Unit) {
        val client = client() ?: return
        viewModelScope.launch { block(client) }
    }
}

/** What the screen can ask for. Defaults do nothing, for renders that only show a state. */
data class CloudAccountActions(
    val retry: () -> Unit = {},
    val connect: (intent: String, invite: String?) -> Unit = { _, _ -> },
    val cancelConnect: () -> Unit = {},
    val run: (operation: String) -> Unit = {},
    val setPolicy: (String) -> Unit = {},
    val openSignIn: (url: String) -> Unit = {},
    val openPage: (url: String) -> Unit = {},
)

/**
 * Settings → Omnesis account: the account link and remote access through the optional cloud
 * relay, with the portal page's states, wording and actions. One state headline, a box that
 * appears only when something is wrong, then three short sections: the account, remote access
 * and new devices. The gateway's other addresses are under Gateway settings, Connectivity.
 */
@Composable
fun CloudAccountScreen(onBack: () -> Unit, vm: CloudAccountViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    LifecycleResumeEffect(Unit) {
        vm.startPolling()
        onPauseOrDispose { vm.stopPolling() }
    }
    LaunchedEffect(state.launchUrl) {
        state.launchUrl?.let {
            openInCustomTab(context, it)
            vm.launched()
        }
    }
    // A gateway that stopped offering these settings has nothing to show here.
    LaunchedEffect(state.absent) { if (state.absent) onBack() }
    CloudAccountContent(
        state = state,
        onBack = onBack,
        route = vm.route,
        actions = CloudAccountActions(
            retry = vm::refresh,
            connect = vm::connect,
            cancelConnect = vm::cancelConnect,
            run = vm::run,
            setPolicy = vm::setPolicy,
            openSignIn = { openInCustomTab(context, it); vm.launched() },
            openPage = { url -> runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } },
        ),
    )
}

/** Dates and times in the phone's own format. [zone] is a parameter so a render does not depend on its machine. */
private class RelayDates(zone: TimeZone) {
    private val day = DateFormat.getDateInstance(DateFormat.MEDIUM).apply { timeZone = zone }
    private val clock = DateFormat.getTimeInstance(DateFormat.SHORT).apply { timeZone = zone }
    fun date(millis: Long): String = day.format(Date(millis))
    fun clock(millis: Long): String = clock.format(Date(millis))
}

@Composable
fun CloudAccountContent(
    state: CloudAccountSettingsController.State,
    onBack: () -> Unit,
    actions: CloudAccountActions = CloudAccountActions(),
    route: PhoneRoute = PhoneRoute(null),
    zone: TimeZone = TimeZone.getDefault(),
    now: () -> Long = System::currentTimeMillis,
) = GatewaySettingsScaffold("Omnesis account", onBack) { modifier ->
    val status = state.status
    when {
        status == null && state.loading -> LoadingView(modifier, style = LoadingStyle.Cards)
        status == null -> GatewayErrorView(
            context = "load your Omnesis account",
            error = state.loadError,
            onRetry = actions.retry,
            onOpenSettings = onBack,
            modifier = modifier.testTag("cloudAccount.unreachable"),
        )
        else -> GroupedColumn(modifier.testTag("cloudAccount.screen")) {
            val phase = state.phase ?: return@GroupedColumn
            val dates = RelayDates(zone)
            // One change at a time.
            val canAct = state.busy == null
            PhaseHero(status, phase, state, canAct, dates, actions)
            state.error?.let { GroupedSection(modifier = Modifier.testTag("cloudAccount.error")) { NoteRow(it, Tone.DANGER) } }
            accountNotice(status)?.let { GroupedSection(modifier = Modifier.testTag("cloudAccount.notice")) { NoteRow(it) } }
            existingAccountNotice(status)?.let {
                GroupedSection {
                    NoteRow(it)
                    ActionRow(stringResource(R.string.gateway_settings_ok), enabled = canAct) { actions.run("connect/acknowledge") }
                }
            }
            val problems = cloudAccountProblems(status, phase, dates::date)
            if (cloudAccountTroubled(status, problems, phase)) {
                ProblemsGroup(problems) { cloudAccountDiagnostics(status, phase, now()) }
            }
            if (phase.established) {
                val usesRelay = route.uses(status.hostname)
                AccountSection(status, actions)
                RemoteAccessSection(status, state.busy, canAct, usesRelay, actions)
                // Devices sign in through a linked account, so without one the setting decides nothing.
                status.deviceEnrollment?.takeIf { status.account?.linked == true }?.let {
                    NewDevicesSection(it, canAct, actions)
                    SignInsSection(it, dates::date, actions.openPage)
                }
                UnlinkSection(status, state.busy, canAct, usesRelay, actions)
            }
        }
    }
}

@Composable
private fun PhaseHero(
    status: CloudRelayStatus,
    phase: CloudAccountPhase,
    state: CloudAccountSettingsController.State,
    canAct: Boolean,
    dates: RelayDates,
    actions: CloudAccountActions,
) {
    val c = OmTheme.colors
    val busy = state.busy
    val connectError = status.connect?.error ?: status.enrollment?.error
    // Trying an unfinished connection again brings back the choice of account.
    var retrying by remember { mutableStateOf(false) }
    // Before a connect, and after the relay refused to create the account, the ways to connect.
    if (cloudAccountChoosing(status, phase)) {
        val signup = state.signup
        Hero(
            dot = null,
            title = if (signup == RelaySignupAccess.Closed) stringResource(R.string.cloud_account_closed_title)
                else "Enroll this gateway in your Omnesis Account",
            lede = "An Omnesis account lets you reach your gateway from your phone and laptop outside your home network " +
                "and pair new devices by signing in. Traffic is encrypted end to end, and the keys never leave this gateway. " +
                "Connecting gives this gateway a public address and a certificate.",
        ) { ConnectChoices(state, signup, canAct, actions) }
        return
    }
    when (phase) {
        // Always a choice, offered above.
        CloudAccountPhase.NotConnected -> Unit
        CloudAccountPhase.Waiting -> Hero(
            dot = c.accent,
            progress = true,
            title = if (status.connect?.verification == null) "Sign in to your Omnesis account" else "Verify this gateway setup",
            lede = if (status.connect?.verification == null) "Continue in the sign-in page to finish connecting. This screen updates by itself."
                else "Open the security check before signing in. It usually completes automatically and may ask you to confirm you are human.",
        ) {
            cloudAccountConnectUrl(status.connect)?.let { url ->
                PrimaryButton(if (status.connect?.verification == null) "Open sign-in" else "Open security check", enabled = canAct, modifier = Modifier.testTag("cloudAccount.openSignIn")) { actions.openSignIn(url) }
            }
            GroupedSecondaryButton(if (busy == "connect/cancel") "Cancelling…" else "Cancel", enabled = canAct, modifier = Modifier.testTag("cloudAccount.cancel"), onClick = actions.cancelConnect)
            Elsewhere(status, dates)
        }
        CloudAccountPhase.Registering -> Hero(
            dot = c.accent,
            progress = true,
            title = stringResource(R.string.cloud_account_registering_title),
            lede = stringResource(R.string.cloud_account_registering_detail),
        )
        CloudAccountPhase.Linking -> Hero(c.accent, "Connecting to your Omnesis account…", "Almost done.", progress = true)
        CloudAccountPhase.Unfinished -> Hero(c.warning, stringResource(R.string.gateway_settings_connecting_didnt_finish), unfinishedLede(status)) {
            if (retrying) {
                ConnectChoices(state, state.signup, canAct, actions)
            } else {
                PrimaryButton(stringResource(R.string.gateway_settings_try_again), enabled = canAct) { retrying = true }
                GroupedSecondaryButton(
                    if (busy == "start-over") stringResource(R.string.gateway_settings_starting_over) else stringResource(R.string.gateway_settings_start_over),
                    enabled = canAct && status.can?.startOver == true,
                    modifier = Modifier.testTag("cloudAccount.startOver"),
                ) { actions.run("start-over") }
            }
        }
        CloudAccountPhase.Failed -> Hero(
            dot = c.danger,
            title = "Couldn't connect",
            lede = cloudAccountErrorText(connectError) ?: "The connection could not be set up. Nothing on this gateway changed.",
        ) {
            // Whoever got this far has an account or declined to make one, so a retry signs in.
            PrimaryButton(if (busy == "connect") "Connecting…" else "Try again", enabled = canAct) { actions.connect("existing", null) }
        }
        CloudAccountPhase.Connected -> Hero(
            dot = c.success,
            title = "Connected as",
            hostname = status.hostname ?: "your gateway",
            lede = "Your devices can reach this gateway from anywhere. Traffic is encrypted end to end, and the keys never leave this gateway.",
        )
        CloudAccountPhase.Reconnecting -> Hero(
            dot = c.warning,
            title = "Reconnecting…",
            lede = "Devices on your home network keep working. Devices away from home reconnect when the connection returns.",
        )
        CloudAccountPhase.Disconnected -> Hero(
            dot = c.warning,
            title = "Disconnected",
            lede = cloudAccountErrorText(status.tunnel?.lastError) ?: "Remote access dropped. Devices on your home network keep working.",
        ) {
            PrimaryButton(
                if (busy == "reconnect") "Reconnecting…" else "Reconnect",
                enabled = canAct && status.can?.reconnect == true,
            ) { actions.run("reconnect") }
        }
        CloudAccountPhase.Off -> Hero(
            dot = c.textMuted,
            title = "Remote access is off",
            lede = "This gateway keeps its address. Turn remote access back on to reach it from anywhere.",
        ) {
            PrimaryButton(
                if (busy == "enable") "Turning on…" else "Turn on",
                enabled = canAct && status.can?.enable == true,
                modifier = Modifier.testTag("cloudAccount.turnOn"),
            ) { actions.run("enable") }
        }
        CloudAccountPhase.Unavailable -> Hero(
            dot = c.textMuted,
            title = "Remote access isn't available",
            lede = cloudAccountErrorText(status.serviceError)
                ?: "This installation is not set up for Omnesis accounts. Direct connections and QR pairing keep working.",
        )
    }
}

/**
 * The ways into a connect. Both start the same sign-in; the relay's page opens on the matching form.
 * Where the relay creates no account, only signing in to an existing one is offered, with the
 * reason; where it needs an invite, that is pasted first.
 */
@Composable
private fun ConnectChoices(
    state: CloudAccountSettingsController.State,
    signup: RelaySignupAccess,
    canAct: Boolean,
    actions: CloudAccountActions,
) {
    val connecting = state.busy == "connect"
    val existing = if (connecting && state.connectIntent == "existing") "Connecting…" else "I already have one"
    if (cloudAccountOffersCreate(signup)) {
        val invited = signup == RelaySignupAccess.InviteOnly
        var invite by rememberSaveable { mutableStateOf("") }
        // The last refusal is about the invite as it was sent, so editing it clears it.
        var edited by remember { mutableStateOf(false) }
        val token = if (invited) cloudAccountInvite(invite) else null
        if (invited) {
            val problem = inviteRefusal(state.signupRefusal ?: state.status?.connect?.error).takeIf { !edited }
                ?: stringResource(R.string.gateway_settings_that_isnt_a_whole_invite_link_copy_all).takeIf { token == null && invite.isNotEmpty() }
            InviteField(invite, problem, enabled = canAct) { invite = it; edited = true }
        }
        PrimaryButton(
            if (connecting && state.connectIntent == "create") "Connecting…" else "Create an Omnesis account",
            enabled = canAct && (!invited || token != null),
            modifier = Modifier.testTag("cloudAccount.create"),
        ) { edited = false; actions.connect("create", token) }
        GroupedSecondaryButton(existing, enabled = canAct, modifier = Modifier.testTag("cloudAccount.existing")) { actions.connect("existing", null) }
        return
    }
    ButtonNote(stringResource(R.string.cloud_account_signup_closed), Modifier.testTag("cloudAccount.signupNote"))
    PrimaryButton(existing, enabled = canAct, modifier = Modifier.testTag("cloudAccount.existing")) { actions.connect("existing", null) }
}

/** Finishing the sign-in on another device: the relay's address and the code to enter there. */
@Composable
private fun Elsewhere(status: CloudRelayStatus, dates: RelayDates) {
    val elsewhere = cloudAccountElsewhere(status) ?: return
    GroupedSection(
        header = stringResource(R.string.cloud_account_elsewhere),
        footer = elsewhere.expiresAtMillis?.let { stringResource(R.string.cloud_account_code_until, dates.clock(it)) },
        modifier = Modifier.padding(top = OmSpacing.md),
    ) {
        GroupedRow(stringResource(R.string.cloud_account_elsewhere_visit), elsewhere.shownAddress)
        CodeRow(elsewhere.code, stringResource(R.string.cloud_account_elsewhere_code), Modifier.testTag("cloudAccount.code"))
    }
}

/**
 * What is wrong: a plain sentence per problem, and the details to paste when asking for help.
 * [messages] may be empty when the headline already says what is wrong.
 */
@Composable
private fun ProblemsGroup(messages: List<String>, details: () -> String) {
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(2_000)
            copied = false
        }
    }
    GroupedSection(
        header = if (messages.isEmpty()) null else cloudAccountProblemsTitle(messages.size),
        footer = CLOUD_ACCOUNT_PROBLEMS_HELP,
        modifier = Modifier.testTag("cloudAccount.problems"),
    ) {
        messages.forEach { NoteRow(it, Tone.WARNING) }
        ActionRow(if (copied) "Copied" else "Copy details", modifier = Modifier.testTag("cloudAccount.copyDetails")) {
            clipboard.setText(AnnotatedString(details()))
            copied = true
        }
    }
}

@Composable
private fun AccountSection(status: CloudRelayStatus, actions: CloudAccountActions) {
    if (!cloudAccountShown(status)) return
    val accountPage = cloudAccountPageUrl(status.config?.relayUrl).takeIf { cloudAccountLinked(status) }
    GroupedSection(header = "Account", modifier = Modifier.testTag("cloudAccount.account")) {
        GroupedRow(cloudAccountLine(status), cloudAccountHints(status).joinToString("\n").ifEmpty { null })
        if (accountPage != null) {
            ActionRow(CLOUD_ACCOUNT_MANAGE, modifier = Modifier.testTag("cloudAccount.manage")) { actions.openPage(accountPage) }
        }
    }
}

/** Leaving the account, alone at the end of the page and asked twice: a tap does not undo it. */
@Composable
private fun UnlinkSection(status: CloudRelayStatus, busy: String?, canAct: Boolean, usesRelay: Boolean, actions: CloudAccountActions) {
    if (!cloudAccountShown(status) || !cloudAccountLinked(status)) return
    val omnesis = cloudAccountUsesAccount(status)
    if (if (omnesis) status.account?.canUnlink != true else status.google?.canUnlink != true) return
    val operation = if (omnesis) "account/unlink" else "google/unlink"
    val unlinking = busy == operation
    var asking by remember { mutableStateOf(false) }
    GroupedSection {
        ActionRow(
            if (unlinking) CLOUD_ACCOUNT_UNLINKING else CLOUD_ACCOUNT_UNLINK,
            enabled = canAct,
            danger = true,
            busy = unlinking,
            modifier = Modifier.testTag("cloudAccount.unlink"),
        ) { asking = true }
    }
    if (!asking) return
    Confirm(
        title = CLOUD_ACCOUNT_UNLINK_TITLE,
        text = if (usesRelay) "$CLOUD_ACCOUNT_UNLINK_TEXT ${phoneRouteWarning()}" else CLOUD_ACCOUNT_UNLINK_TEXT,
        action = CLOUD_ACCOUNT_UNLINK_CONFIRM,
        onDismiss = { asking = false },
        onConfirm = { actions.run(operation) },
    )
}

/**
 * The public address, whether it answers, and the control that stops access from outside.
 * While remote access is off the headline's own button turns it back on.
 */
@Composable
private fun RemoteAccessSection(status: CloudRelayStatus, busy: String?, canAct: Boolean, usesRelay: Boolean, actions: CloudAccountActions) {
    val enabled = status.enabled == true
    val address = status.publicMcp?.url?.takeIf { it.isNotBlank() }
    if (address == null && !enabled) return
    var asking by remember { mutableStateOf(false) }
    if (asking) TurnOffRelayDialog(onDismiss = { asking = false }) { asking = false; actions.run("disable") }
    GroupedSection(
        header = "Remote access",
        footer = CLOUD_ACCOUNT_TURN_OFF_FOOTNOTE.takeIf { enabled },
        modifier = Modifier.testTag("cloudAccount.remoteAccess"),
    ) {
        if (address != null) {
            CopyRow(address, modifier = Modifier.testTag("cloudAccount.address"))
            cloudAccountAddressState(status)?.let {
                GroupedContent(Modifier.testTag("cloudAccount.addressState"), joined = true) { Note(it) }
            }
        }
        if (enabled) {
            ActionRow(
                if (busy == "disable") "Turning off…" else "Turn off",
                enabled = canAct && status.can?.disable == true,
                busy = busy == "disable",
                modifier = Modifier.testTag("cloudAccount.turnOff"),
            ) { if (usesRelay) asking = true else actions.run("disable") }
        }
    }
}

@Composable
private fun NewDevicesSection(enrollment: DeviceEnrollmentSettings, canAct: Boolean, actions: CloudAccountActions) = GroupedSection(
    header = "New devices",
    footer = "What happens when a new device signs in to your Omnesis account.",
    modifier = Modifier.testTag("cloudAccount.newDevices"),
) {
    PickRow(
        "Join automatically",
        selected = enrollment.policy == "automatic",
        enabled = canAct,
        caption = "A device joins once you sign in to your Omnesis account with a sign-in this gateway trusts. You're notified and can remove it any time.",
    ) { actions.setPolicy("automatic") }
    PickRow(
        "Ask me first",
        selected = enrollment.policy == "ask",
        enabled = canAct,
        caption = "A device waits until you approve it on a device you already use, and the codes match. Someone with your Google password still can't get in.",
    ) { actions.setPolicy("ask") }
}

/** The state headline: one sentence of what is true and one of what it means, then what can be done about it. */
@Composable
private fun Hero(
    dot: Color?,
    title: String,
    lede: String,
    progress: Boolean = false,
    /** Set apart from the title: the address this gateway is connected as. */
    hostname: String? = null,
    actions: @Composable ColumnScope.() -> Unit = {},
) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth().testTag("cloudAccount.hero"), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        PageHeader(
            title,
            Modifier.padding(bottom = OmSpacing.xs),
            detail = lede,
            mark = when {
                progress -> ({ OmSpinner(Modifier.size(16.dp), color = c.accent, strokeWidth = 2.dp) })
                dot != null -> ({ Box(Modifier.size(9.dp).background(dot, CircleShape)) })
                else -> null
            },
        ) {
            hostname?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
                    color = c.textPrimary,
                    modifier = Modifier.testTag("cloudAccount.hostname"),
                )
            }
        }
        actions()
    }
}

/** A sentence that belongs to the button beside it. */
@Composable
internal fun ButtonNote(text: String, modifier: Modifier = Modifier) = Text(
    text,
    style = MaterialTheme.typography.bodyMedium,
    color = OmTheme.colors.textSecondary,
    modifier = modifier.padding(horizontal = OmSpacing.xs),
)

@Composable
private fun PrimaryButton(label: String, enabled: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) =
    GroupedConfirmButton(SheetConfirm(label, enabled = enabled, onConfirm = onClick), modifier.fillMaxWidth())
