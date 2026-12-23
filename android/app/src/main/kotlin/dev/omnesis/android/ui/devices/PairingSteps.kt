// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.BrowserCertificateVerdict
import dev.omnesis.android.transport.dto.PendingPairing

/**
 * Whether the owner chooses the address a code is redeemed at. An integration is set up by
 * whoever wrote it, so its code comes without one.
 */
internal fun pairingChoosesAddress(kind: String?): Boolean = kind != null && kind != "integration"

/** One line of what to do with a pairing code on the device it is for. */
internal sealed interface PairingStep {
    data class Say(val text: DeviceText) : PairingStep

    /** Something to copy exactly: a command, or the address to open. */
    data class Copy(val text: String) : PairingStep

    data class Note(val text: DeviceText) : PairingStep
}

/** How a device that scans nothing redeems its code at [gatewayUrl]. */
internal fun pairingSteps(kind: String?, gatewayUrl: String, pairingCode: String): List<PairingStep> {
    val url = gatewayUrl.trimEnd('/')
    return when (kind) {
        "collector" -> listOf(
            PairingStep.Say(words(R.string.device_care_pair_collector_fresh)),
            PairingStep.Copy("curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url $url"),
            PairingStep.Note(words(R.string.device_care_pair_collector_fingerprint, "`--trust-fingerprint`")),
            PairingStep.Say(words(R.string.device_care_pair_collector_cli)),
            PairingStep.Copy("omnesis pair $pairingCode --gateway-url $url --save ~/.config/omnesis/collector-token"),
        )
        "portal" -> listOf(
            PairingStep.Say(words(R.string.device_care_pair_portal)),
            PairingStep.Copy("$url/portal/"),
            PairingStep.Note(words(R.string.device_care_pair_portal_note)),
        )
        "browser" -> listOf(
            PairingStep.Say(words(R.string.device_care_pair_browser)),
            PairingStep.Copy(url),
            PairingStep.Note(words(R.string.device_care_pair_browser_note)),
        )
        else -> listOf(
            PairingStep.Say(words(R.string.device_care_pair_cli)),
            PairingStep.Copy("omnesis pair $pairingCode --gateway-url $url"),
            PairingStep.Say(words(R.string.device_care_pair_cli_no_cli)),
            PairingStep.Copy(
                """
                curl -X POST $url/devices/pair \
                  -H 'Content-Type: application/json' \
                  -d '{"pairingCode":"$pairingCode"}'
                """.trimIndent(),
            ),
        )
    }
}

@Composable
internal fun PairingStepsView(pending: PendingPairing, kind: String?, gatewayUrl: String) {
    val c = OmTheme.colors
    var copied by remember(gatewayUrl) { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxWidth().testTag("pair.steps"), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (kind == "browser") pending.browserCertificate?.let { BrowserCertificateNotice(it) }
        pairingSteps(kind, gatewayUrl, pending.pairingCode).forEach { step ->
            when (step) {
                is PairingStep.Say -> Words(step.text.show(), c.textPrimary)
                is PairingStep.Note -> Words(step.text.show(), c.textSecondary)
                is PairingStep.Copy -> Copyable(step.text, copied == step.text) { copied = step.text }
            }
        }
    }
}

@Composable
private fun Words(text: String, color: Color) {
    Text(withCode(text), fontSize = 13.sp, lineHeight = 18.sp, color = color)
}

@Composable
private fun Copyable(text: String, copied: Boolean, onCopied: () -> Unit) {
    val c = OmTheme.colors
    val clipboard = LocalClipboardManager.current
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(OmRadius.medium)).background(c.bgSecondary)) {
        Box(Modifier.weight(1f).padding(OmSpacing.sm)) {
            SelectionContainer {
                Text(text, fontSize = 12.sp, lineHeight = 17.sp, fontFamily = FontFamily.Monospace, color = c.textPrimary)
            }
        }
        IconButton(onClick = { clipboard.setText(AnnotatedString(text)); onCopied() }) {
            Icon(
                if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy,
                contentDescription = stringResource(R.string.device_care_pair_copy_command),
                tint = c.accent,
                modifier = Modifier.size(18.dp),
            )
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
    val uriHandler = LocalUriHandler.current
    val blocked = verdict.status == "untrusted"
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(OmRadius.large)).background(c.bgSecondary).padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        verdict.title?.let {
            Text(it, fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold, color = if (blocked) c.danger else c.textPrimary)
        }
        verdict.message?.let { Words(it, c.textSecondary) }
        verdict.remedy?.let { Words("${stringResource(R.string.device_care_pair_certificate_fix)} $it", c.textSecondary) }
        if (blocked) Words(stringResource(R.string.device_care_pair_certificate_aside), c.textSecondary)
        verdict.docsUrl?.let { url ->
            TextButton(onClick = { runCatching { uriHandler.openUri(url) } }, contentPadding = PaddingValues(0.dp)) {
                Text(stringResource(R.string.device_care_pair_certificate_link), fontSize = 13.sp, color = c.accent)
            }
        }
    }
}
