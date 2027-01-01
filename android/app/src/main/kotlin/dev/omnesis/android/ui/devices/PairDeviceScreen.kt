// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.AwayFromHomeHint
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.PairingAddressOption
import dev.omnesis.android.transport.dto.PairingAddressPlan
import dev.omnesis.android.transport.dto.PairingCertificatePin
import dev.omnesis.android.transport.dto.PendingPairing
import dev.omnesis.android.ui.access.AgentCopyRow
import dev.omnesis.android.ui.common.DisclosureRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.settings.gateway.ChoiceRow
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow
import dev.omnesis.android.ui.settings.gateway.WebLink
import kotlinx.coroutines.delay

/**
 * Pair-a-new-device surface — Android counterpart of the iOS `PairDeviceView`
 * and a port of the portal's "Pair a new device" section. The gateway mints a
 * one-time pairing code (`POST /admin/devices/pair`); we render the code AND a
 * scannable QR generated from the server-encoded payload
 * (`POST /admin/devices/pair-qr`). For a phone the gateway judges every address
 * it could put in the code (`POST /admin/devices/pair-addresses`): the screen
 * opens on its recommendation, offers the other usable addresses with where each
 * works, and names the ones that phone cannot use with the reason. The labels,
 * summaries and reasons are the gateway's. The commands other devices run name an address
 * from the same plan, and carry what they need to trust the gateway's own certificate there.
 *
 * The form is the kind picker and the generate action: the gateway grants each
 * kind its canonical scopes, so nothing else is chosen here. Credentials with
 * custom scopes are issued from the CLI.
 */
@Composable
fun PairDeviceContent(
    pending: PendingPairing?,
    kind: String?,
    qrPayload: String?,
    qrError: String?,
    submitting: Boolean,
    error: String?,
    onPair: (DevicePairingRequest) -> Unit,
    repairTarget: DeviceRecord? = null,
    /** The gateway's addresses for the device the code is for; null while it is being asked. */
    addressPlan: PairingAddressPlan? = null,
    planError: String? = null,
    selectedUrl: String? = null,
    onSelectAddress: (String) -> Unit = {},
    /** Opens both disclosures from the start, for a render that shows everything. */
    expanded: Boolean = false,
    /** Given where this phone may put an integration on an access level, which its code is made with. */
    integrationAccess: IntegrationAccess? = null,
    /** The address this phone reaches the gateway at, for an integration the gateway offers no address for. */
    gatewayUrl: String? = null,
    /** The access level a new integration's code was made with. */
    levelName: String? = null,
    initialRequest: DevicePairingRequest = DevicePairingRequest("ios"),
) {
    if (pending != null) {
        PairingResultContent(
            pending = pending,
            kind = kind,
            qrPayload = qrPayload,
            qrError = qrError,
            repairTarget = repairTarget,
            addressPlan = addressPlan,
            planError = planError,
            selectedUrl = selectedUrl,
            onSelectAddress = onSelectAddress,
            expanded = expanded,
            gatewayUrl = gatewayUrl,
            answers = integrationAnswers(levelName, repairTarget?.accessLevelId, integrationAccess?.overview),
        )
    } else {
        if (repairTarget != null) {
            RepairDeviceForm(
                device = repairTarget,
                submitting = submitting,
                error = error,
                onRepair = { onPair(DevicePairingRequest(repairTarget.kind)) },
            )
        } else PairDeviceForm(
            submitting = submitting,
            error = error,
            onPair = onPair,
            integrationAccess = integrationAccess,
            initialRequest = initialRequest,
        )
    }
}

/** The pair sheet's column: what it is for, then groups of rows. */
@Composable
private fun PairSheetColumn(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = OmSpacing.lg).padding(bottom = OmSpacing.xl),
    verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
    content = content,
)

@Composable
internal fun RepairDeviceForm(
    device: DeviceRecord,
    submitting: Boolean,
    error: String?,
    onRepair: () -> Unit,
) = PairSheetColumn {
    PageHeader(
        stringResource(R.string.pair_repair_title, device.name),
        detail = stringResource(if (device.kind == INTEGRATION_KIND) R.string.pair_repair_integration else R.string.pair_repair_body, device.name),
    )
    CodeButton(stringResource(R.string.pair_get_repair_code), submitting, enabled = true, error, onRepair)
}

/** Asks the gateway for a code, and says why it gave none. */
@Composable
private fun CodeButton(label: String, submitting: Boolean, enabled: Boolean, error: String?, onClick: () -> Unit) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        Button(
            onClick = onClick,
            enabled = enabled && !submitting,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
        ) {
            if (submitting) {
                OmSpinner(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = c.textMuted)
                Spacer(Modifier.size(OmSpacing.sm))
            }
            Text(if (submitting) stringResource(R.string.pair_getting_code) else label, fontWeight = FontWeight.SemiBold)
        }
        error?.let { Note(it, Tone.DANGER) }
    }
}

/**
 * Kinds the app offers to pair: the portal's list. An integration's access level is chosen with its
 * code, so it is offered where the gateway takes the owner's decisions from this phone.
 */
internal fun pairKinds(ownerActions: Boolean): List<String> =
    listOf("collector", "cli", "portal", "ios", "android", "agent") + listOfNotNull(INTEGRATION_KIND.takeIf { ownerActions }) + "browser"

internal fun agentConnectCommands(gatewayUrl: String, pairingCode: String, pin: PairingCertificatePin? = null): List<String> =
    listOf("openclaw", "hermes").map {
        "omnesis connect $it --gateway-url ${gatewayUrl.trimEnd('/')} --code $pairingCode${trustFlag(pin)}"
    }

/**
 * Whether an integration's commands fall back to the address this phone reaches the gateway at: the gateway did
 * not say which addresses serve it. One that refused them all said so, and gets no command.
 */
internal fun integrationAddressUnknown(plan: PairingAddressPlan?, planError: String?): Boolean =
    planError != null || (plan != null && plan.addresses.isEmpty())

@Composable
internal fun PairDeviceForm(
    submitting: Boolean,
    error: String?,
    onPair: (DevicePairingRequest) -> Unit,
    integrationAccess: IntegrationAccess? = null,
    initialRequest: DevicePairingRequest = DevicePairingRequest("ios"),
) {
    var request by remember { mutableStateOf(initialRequest) }
    PairSheetColumn {
        PageHeader(stringResource(R.string.pair_title), detail = stringResource(R.string.pair_about))
        GroupedSection {
            ChoiceRow(
                stringResource(R.string.pair_kind),
                pairKinds(ownerActions = integrationAccess != null),
                request.kind,
                enabled = !submitting,
                name = { DeviceKindMeta.label(it) },
            ) { request = request.copy(kind = it) }
        }
        if (request.kind == INTEGRATION_KIND) IntegrationPairFields(request, integrationAccess?.overview, enabled = !submitting) { request = it }
        CodeButton(stringResource(R.string.pair_get_code), submitting, request.ready, error) { onPair(request) }
    }
}

@Composable
private fun PairingResultContent(
    pending: PendingPairing,
    kind: String?,
    qrPayload: String?,
    qrError: String?,
    repairTarget: DeviceRecord?,
    addressPlan: PairingAddressPlan?,
    planError: String?,
    selectedUrl: String?,
    onSelectAddress: (String) -> Unit,
    expanded: Boolean,
    gatewayUrl: String?,
    answers: IntegrationAnswers,
) = PairSheetColumn {
    val title = repairTarget?.let { stringResource(R.string.pair_repair_title, it.name) } ?: stringResource(R.string.pair_title)
    PageHeader(title) { PairingCode(pending) }
    if (kind == null) {
        PairingStepGroup(stringResource(R.string.pair_step_generic)) { AgentCopyRow("omnesis devices pair") }
    } else if (kind == INTEGRATION_KIND && gatewayUrl != null && integrationAddressUnknown(addressPlan, planError)) {
        IntegrationRedeemSteps(gatewayUrl, pending.pairingCode, answers)
    } else {
        PairAddressed(pending, kind, addressPlan, planError, selectedUrl, qrPayload, qrError, onSelectAddress, repairTarget, expanded, answers)
    }
}

/** The code, and how long it still works. */
@Composable
private fun PairingCode(pending: PendingPairing) {
    val c = OmTheme.colors
    val spoken = stringResource(R.string.pair_code_spoken, pending.pairingCode)
    SelectionContainer {
        Text(
            pending.pairingCode,
            style = MaterialTheme.typography.headlineMedium.copy(fontFamily = FontFamily.Monospace),
            fontWeight = FontWeight.Normal,
            color = c.textPrimary,
            modifier = Modifier.semantics { contentDescription = spoken },
        )
    }
    PairingCountdown(pending)
}

/** How long a code still works, second by second. */
@Composable
internal fun PairingCountdown(pending: PendingPairing) {
    val c = OmTheme.colors
    // A rendered page shows the code as it was made: a countdown there would change every second.
    val frozen = LocalInspectionMode.current
    var left by remember(pending) {
        mutableStateOf(if (frozen) pairingTimeLeft(540_000, 0) else pairingTimeLeft(pending.expiresAt, System.currentTimeMillis()))
    }
    LaunchedEffect(pending, frozen) {
        while (!frozen && left != null) {
            delay(1_000)
            left = pairingTimeLeft(pending.expiresAt, System.currentTimeMillis())
        }
    }
    Text(
        left?.let { stringResource(R.string.pair_expires, it) } ?: stringResource(R.string.pair_expired),
        style = MaterialTheme.typography.bodyMedium,
        color = if (left == null) c.danger else c.textSecondary,
    )
}

/**
 * The code at the address the gateway recommends: a phone gets the QR, and any other device its commands or steps. The address is always the gateway's own, never one built from how this app reaches the gateway.
 */
@Composable
private fun PairAddressed(
    pending: PendingPairing,
    kind: String,
    plan: PairingAddressPlan?,
    planError: String?,
    selectedUrl: String?,
    qrPayload: String?,
    qrError: String?,
    onSelectAddress: (String) -> Unit,
    repairTarget: DeviceRecord?,
    expanded: Boolean,
    answers: IntegrationAnswers,
) {
    val phone = DeviceKindMeta.usesQr(kind)
    if (planError != null) {
        val failed = if (phone) R.string.pair_qr_failed else R.string.pair_address_failed
        return GroupedSection { NoteRow(stringResource(failed, planError), Tone.DANGER) }
    }
    if (plan == null) return GroupedSection { WaitingRow(stringResource(R.string.pair_finding)) }
    val selected = plan.selected(selectedUrl)
    if (selected == null) {
        GroupedSection {
            val none = when {
                phone -> R.string.pair_no_address_qr
                redeemedByCommand(kind) -> R.string.pair_no_address_command
                else -> R.string.pair_no_address
            }
            NoteRow(stringResource(none), Tone.DANGER)
        }
        if (plan.refused.isNotEmpty()) GroupedSection(stringResource(R.string.pair_refused)) { RefusedAddresses(plan) }
        // The numbered steps end in scanning a code, which only a phone does.
        if (phone) plan.awayFromHome?.let { AwayFromHome(it, plan.platform, pairingNoun(kind)) }
        else GroupedSection { WebLink(stringResource(R.string.pair_away_docs), AWAY_FROM_HOME_DOCS_URL) }
        return
    }
    if (phone) {
        QrSection(qrPayload, qrError, selected, repairTarget)
        AddressSection(plan, selected, onSelectAddress, expanded)
        plan.awayFromHome?.let { AwayFromHome(it, plan.platform, pairingNoun(kind)) }
        if (qrPayload != null) CantScan(qrPayload, selected, expanded)
    } else {
        when (kind) {
            "agent" -> PairingStepGroup(stringResource(R.string.pair_step_agent), pinNote(selected.certificatePin)?.show()) {
                agentConnectCommands(selected.gatewayUrl, pending.pairingCode, selected.certificatePin).forEach { AgentCopyRow(it) }
            }
            INTEGRATION_KIND -> IntegrationRedeemSteps(
                selected.gatewayUrl, pending.pairingCode, answers, pin = selected.certificatePin,
            )
            else -> PairingStepsView(pending, kind, selected)
        }
        AddressSection(plan, selected, onSelectAddress, expanded)
    }
}

@Composable
private fun QrSection(payload: String?, error: String?, selected: PairingAddressOption, repairTarget: DeviceRecord?) {
    val scan = repairTarget?.let { stringResource(R.string.pair_scan_on, it.name) } ?: stringResource(R.string.pair_scan_new)
    GroupedSection(footer = scan) {
        if (error != null && payload == null) return@GroupedSection NoteRow(stringResource(R.string.pair_qr_make_failed, error), Tone.DANGER)
        val spoken = stringResource(if (payload == null) R.string.pair_qr_making else R.string.pair_qr_spoken, selected.host)
        Box(Modifier.fillMaxWidth().padding(OmSpacing.lg).semantics { contentDescription = spoken }, contentAlignment = Alignment.Center) {
            if (payload != null) QrCodeView(payload = payload) else Box(Modifier.size(220.dp), contentAlignment = Alignment.Center) { OmSpinner(color = OmTheme.colors.accent) }
        }
    }
}

/** What the pairing screen calls the row over the other addresses, or null when there is nothing under it. */
internal fun pairAlternativesTitle(plan: PairingAddressPlan): Int? = when {
    plan.usable.size > 1 -> R.string.pair_alternatives
    plan.refused.isNotEmpty() -> R.string.pair_alternatives_refused
    else -> null
}

/** Where a device paired with the chosen address works, in the gateway's words, and the other addresses. */
@Composable
private fun AddressSection(plan: PairingAddressPlan, selected: PairingAddressOption, onSelect: (String) -> Unit, expanded: Boolean) {
    val c = OmTheme.colors
    GroupedSection(stringResource(R.string.pair_gateway_address)) {
        Column(Modifier.padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md).testTag("pair.reach"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(selected.label, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            selected.summary?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
            SelectionContainer {
                Text(selected.host, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace), color = c.textSecondary)
            }
        }
        pairAlternativesTitle(plan)?.let { title ->
            DisclosureRow(stringResource(title), initiallyOpen = expanded, tag = "pair.alternatives") {
                if (plan.usable.size > 1) {
                    plan.usable.forEach { option ->
                        PickRow(pairAddressTitle(option, plan), option.gatewayUrl == selected.gatewayUrl, caption = option.summary) { onSelect(option.gatewayUrl) }
                    }
                }
                if (plan.refused.isNotEmpty()) {
                    GroupedContent {
                        Text(
                            stringResource(R.string.pair_refused),
                            style = MaterialTheme.typography.titleSmall,
                            color = c.textSecondary,
                            modifier = Modifier.semantics { heading() },
                        )
                    }
                    RefusedAddresses(plan)
                }
            }
        }
    }
}

/** The addresses the gateway will not give this device, each with the gateway's reason. */
@Composable
private fun RefusedAddresses(plan: PairingAddressPlan) = plan.refused.forEach {
    GroupedRow(pairAddressTitle(it, plan), it.reason, titleColor = OmTheme.colors.textSecondary, modifier = Modifier.testTag("pair.refused"))
}

private const val AWAY_FROM_HOME_DOCS_URL = "https://omnesis.dev/docs/setup#away-from-home"

/**
 * Both phones need the gateway host and the phone on one tailnet; an iPhone also needs a
 * Tailscale certificate, which needs the host's Tailscale name.
 */
internal fun awayFromHomeSteps(hint: AwayFromHomeHint, platform: String?, noun: String): List<String> = buildList {
    val needsCertificate = platform == "ios"
    if (!hint.onTailnet) add("Install Tailscale on the gateway computer and on the $noun, and sign both in to the same tailnet.")
    if (needsCertificate && hint.onTailnet && hint.tailscaleName == null) add("Turn on MagicDNS for your tailnet in the Tailscale admin console.")
    if (needsCertificate) {
        add(
            "Turn on HTTPS certificates for your tailnet, then run omnesis tls provision on the gateway computer. " +
                "It gets a certificate${hint.tailscaleName?.let { " for $it" } ?: ""} from Tailscale. " +
                "Any phone you paired before this step will need to pair again.",
        )
    }
    add("Create a new pairing code here and scan it.")
}

/** Shown when no offered address reaches beyond the gateway's own network. */
@Composable
private fun AwayFromHome(hint: AwayFromHomeHint, platform: String?, noun: String) {
    GroupedSection(stringResource(R.string.pair_away), modifier = Modifier.testTag("pair.awayFromHome")) {
        awayFromHomeSteps(hint, platform, noun).forEachIndexed { index, step ->
            GroupedContent { Text("${index + 1}. $step", style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textPrimary) }
        }
        WebLink(stringResource(R.string.pair_away_docs), AWAY_FROM_HOME_DOCS_URL)
    }
}

/**
 * The same pairing by hand. Typing the address and the code is offered only where the phone's
 * own trust accepts the gateway; anywhere else the JSON carries the pin.
 */
@Composable
private fun CantScan(payload: String, selected: PairingAddressOption, expanded: Boolean) = GroupedSection {
    DisclosureRow(stringResource(R.string.pair_cant_scan), initiallyOpen = expanded, tag = "pair.cantScan") {
        NoteRow(stringResource(R.string.pair_paste_json))
        CopyRow(payload)
        // A pinned address needs what only the QR or its JSON carries, so it is never typed by hand.
        if (manualEntryOffered(selected)) {
            GroupedContent(Modifier.testTag("pair.manualEntry")) { Note(stringResource(R.string.pair_manual)) }
            CopyRow(selected.gatewayUrl)
        }
    }
}
