// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.BrowserCertificateVerdict
import dev.omnesis.android.transport.dto.PairingAddressOption
import dev.omnesis.android.transport.dto.PairingCertificatePin
import dev.omnesis.android.transport.dto.PendingPairing
import dev.omnesis.android.ui.access.AgentCopyRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.settings.gateway.WebLink

/** Whether a code of this [kind] is redeemed by running a command, rather than scanned or typed in. */
internal fun redeemedByCommand(kind: String?): Boolean = kind in setOf("cli", "collector", "agent", INTEGRATION_KIND)

/**
 * The flag that makes a command check it reached this gateway, at an address where the gateway serves a
 * certificate of its own; empty elsewhere.
 */
internal fun trustFlag(pin: PairingCertificatePin?): String = pin?.let { " --trust-fingerprint ${it.fingerprint}" }.orEmpty()

/** What [trustFlag] is for, said wherever a command carries it. */
internal fun pinNote(pin: PairingCertificatePin?): DeviceText? = pin?.let { words(R.string.pair_step_pin_note, "`--trust-fingerprint`") }

/**
 * The request that redeems a code without the CLI. Where the gateway serves a certificate of its own, curl is
 * held to its public key instead of an authority; without knowing that key there is no safe command, so null.
 */
internal fun redeemByCurl(gatewayUrl: String, body: String, pin: PairingCertificatePin?): String? {
    if (pin != null && pin.publicKey == null) return null
    val trust = pin?.let { " --insecure --pinnedpubkey '${it.publicKey}'" }.orEmpty()
    return "curl$trust -X POST ${gatewayUrl.trimEnd('/')}/devices/pair \\\n  -H 'Content-Type: application/json' \\\n  -d '$body'"
}

/** One thing to do with a pairing code on the device it is for. */
internal data class PairingStep(
    val words: DeviceText,
    /** Something to copy exactly: a command, or the address to open. */
    val copy: String,
    val note: DeviceText? = null,
)

/** How a device that scans nothing redeems its code at [gatewayUrl], whose own certificate [pin] vouches for. */
internal fun pairingSteps(kind: String?, gatewayUrl: String, pairingCode: String, pin: PairingCertificatePin? = null): List<PairingStep> {
    val url = gatewayUrl.trimEnd('/')
    return when (kind) {
        "collector" -> listOf(
            PairingStep(
                words(R.string.pair_step_collector_fresh),
                "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url $url${trustFlag(pin)}",
            ),
            PairingStep(
                words(R.string.pair_step_collector_cli),
                "omnesis pair $pairingCode --gateway-url $url --save ~/.config/omnesis/collector-token${trustFlag(pin)}",
                pinNote(pin),
            ),
        )
        "portal" -> listOf(PairingStep(words(R.string.pair_step_portal), "$url/portal/", words(R.string.pair_step_portal_note)))
        "browser" -> listOf(PairingStep(words(R.string.pair_step_browser), url, words(R.string.pair_step_browser_note)))
        else -> listOfNotNull(
            PairingStep(words(R.string.device_care_pair_cli), "omnesis pair $pairingCode --gateway-url $url${trustFlag(pin)}", pinNote(pin)),
            redeemByCurl(url, """{"pairingCode":"$pairingCode"}""", pin)?.let { PairingStep(words(R.string.pair_step_cli_missing), it) },
        )
    }
}

/** How long a pairing code still works, in minutes and seconds; null once it does not. */
internal fun pairingTimeLeft(expiresAt: Long, now: Long): String? {
    val seconds = (expiresAt - now) / 1000
    return if (seconds > 0) "%d:%02d".format(seconds / 60, seconds % 60) else null
}

/** What to do on the other device: a sentence, what it needs copied, and what happens next. */
@Composable
internal fun PairingStepGroup(words: String, note: String? = null, copies: @Composable () -> Unit) = Column {
    GroupedSection {
        GroupedContent { Text(withCode(words), style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary) }
        copies()
    }
    note?.let { Box(Modifier.padding(horizontal = OmSpacing.xs).padding(top = OmSpacing.sm)) { CodeNote(it) } }
}

@Composable
internal fun PairingStepsView(pending: PendingPairing, kind: String?, address: PairingAddressOption) {
    if (kind == "browser") pending.browserCertificate?.let { BrowserCertificateNotice(it) }
    Column(Modifier.fillMaxWidth().testTag("pair.steps"), verticalArrangement = Arrangement.spacedBy(OmSpacing.xl)) {
        pairingSteps(kind, address.gatewayUrl, pending.pairingCode, address.certificatePin).forEach { step ->
            PairingStepGroup(step.words.show(), step.note?.show()) { AgentCopyRow(step.copy) }
        }
    }
}

/**
 * Said above the steps: the extension can neither pin a certificate nor click through a warning,
 * so one the browser refuses means it can never connect.
 */
@Composable
private fun BrowserCertificateNotice(verdict: BrowserCertificateVerdict) {
    if (verdict.title == null && verdict.message == null) return
    val c = OmTheme.colors
    val blocked = verdict.status == "untrusted"
    GroupedSection(footer = if (blocked) stringResource(R.string.device_care_pair_certificate_aside) else null) {
        GroupedContent {
            verdict.title?.let { Text(it, style = MaterialTheme.typography.titleMedium, color = if (blocked) c.danger else c.textPrimary) }
            verdict.message?.let { CodeNote(it) }
            verdict.remedy?.let { CodeNote("${stringResource(R.string.device_care_pair_certificate_fix)} $it") }
        }
        verdict.docsUrl?.let { WebLink(stringResource(R.string.device_care_pair_certificate_link), it) }
    }
}
