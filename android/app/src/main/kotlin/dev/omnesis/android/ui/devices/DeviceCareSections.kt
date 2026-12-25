// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.QuestionMark
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.DoctorCheck
import dev.omnesis.android.transport.dto.DoctorCheckStatus
import dev.omnesis.android.transport.dto.DoctorReport
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.DisclosureRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.TextAfterIcon
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.ValueRow
import dev.omnesis.android.ui.common.hairlineFrom
import dev.omnesis.android.ui.settings.gateway.WaitingRow
import java.time.Instant

/** What the owner can do to look after a device, beyond pairing and forgetting it. */
data class DeviceCareActions(
    val onUpdate: (List<DeviceRecord>) -> Unit = {},
    /** Null asks every device that can run a check. */
    val onRunHealth: (deviceId: String?) -> Unit = {},
    val onRevoke: (DeviceRecord, TrustedSignIn?) -> Unit = { _, _ -> },
    val onWithdrawRelay: (DeviceRecord) -> Unit = {},
)

@Composable
internal fun DeviceText.show(): String = text(LocalContext.current.resources)

/** Commands the gateway wrote between backticks, set as code. */
internal fun withCode(text: String): AnnotatedString = buildAnnotatedString {
    text.split('`').forEachIndexed { i, part ->
        if (i % 2 == 1) withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(part) } else append(part)
    }
}

@Composable
internal fun DeviceTone.color(): Color = when (this) {
    DeviceTone.Muted -> OmTheme.colors.textSecondary
    DeviceTone.Active -> OmTheme.colors.accent
    DeviceTone.Warning -> OmTheme.colors.warning
    DeviceTone.Danger -> OmTheme.colors.danger
}

/** Something to know about a device, with the explanation and the remedy. */
@Composable
internal fun DeviceNoticeRow(notice: DeviceNotice) {
    val symbol = when (notice.tone) {
        DeviceTone.Muted, DeviceTone.Active -> Icons.Outlined.Download
        DeviceTone.Warning, DeviceTone.Danger -> Icons.Outlined.WarningAmber
    }
    SymbolRow(symbol, notice.tone.color(), notice.title.show(), notice.detail.map { it.show() })
}

/** A sentence beside a symbol that says how it stands, with smaller lines under it. The words may hold commands. */
@Composable
private fun SymbolRow(symbol: ImageVector, tint: Color, title: String, detail: List<String>) {
    val c = OmTheme.colors
    Row(
        Modifier.hairlineFrom(TextAfterIcon).fillMaxWidth().padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Icon(symbol, contentDescription = null, tint = tint, modifier = Modifier.size(22.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(withCode(title), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            detail.forEach { CodeNote(it) }
        }
    }
}

/** The latest health check of one device: what is wrong first, what passed behind one row, and another check. */
@Composable
internal fun DeviceHealth(entry: DeviceDoctorEntry, asking: Boolean, now: Long, onRun: () -> Unit) {
    val c = OmTheme.colors
    val complete = entry.state == DeviceDoctorState.Complete
    val done = entry.completedAt?.takeIf { complete }?.let { at -> runCatching { Instant.parse(at).toEpochMilli() }.getOrNull() }
    GroupedSection(
        stringResource(R.string.device_care_health_heading),
        done?.let { stringResource(R.string.device_care_health_completed, TimeFormat.relative(it, now)) },
    ) {
        healthLine(entry)?.show()?.let { line ->
            if (entry.outstanding) {
                WaitingRow(line)
            } else {
                val failed = complete || entry.state == DeviceDoctorState.Failed
                GroupedContent {
                    Text(withCode(line), style = MaterialTheme.typography.bodyLarge, color = if (failed) c.danger else c.textSecondary)
                }
            }
        }
        entry.report?.takeIf { complete }?.let { DeviceHealthReport(it) }
        if (entry.canRun) {
            val action = when (entry.state) {
                DeviceDoctorState.NotRun -> R.string.device_care_health_run_all
                DeviceDoctorState.Complete -> R.string.device_care_health_run_again
                else -> R.string.device_care_health_retry
            }
            ActionRow(stringResource(action), enabled = !asking, onClick = onRun)
        }
    }
}

@Composable
private fun DeviceHealthReport(report: DoctorReport) {
    val checks = report.sections.values.flatten()
    val failed = checks.filter { it.status == DoctorCheckStatus.Fail }
    val warned = checks.filter { it.status == DoctorCheckStatus.Warn }
    val others = checks - failed.toSet() - warned.toSet()
    if (failed.isEmpty() && warned.isEmpty()) {
        SymbolRow(Icons.Outlined.CheckCircle, OmTheme.colors.success, stringResource(R.string.device_care_health_healthy), emptyList())
    }
    (failed + warned).forEach { DeviceCheckRow(it) }
    if (others.isNotEmpty()) {
        DisclosureRow(stringResource(R.string.device_health_others, others.size)) { others.forEach { DeviceCheckRow(it) } }
    }
}

@Composable
private fun DeviceCheckRow(check: DoctorCheck) {
    val c = OmTheme.colors
    val (symbol, tint) = when (check.status) {
        DoctorCheckStatus.Pass -> Icons.Outlined.Check to c.success
        DoctorCheckStatus.Warn -> Icons.Outlined.WarningAmber to c.warning
        DoctorCheckStatus.Fail -> Icons.Outlined.ErrorOutline to c.danger
        DoctorCheckStatus.NotApplicable -> Icons.Outlined.Remove to c.textMuted
        DoctorCheckStatus.Unknown -> Icons.Outlined.QuestionMark to c.textMuted
    }
    SymbolRow(symbol, tint, check.message, listOfNotNull(check.hint))
}

/** How a phone's notifications reach it, and the relay access its owner can take back. */
@Composable
internal fun DeviceNotifications(device: DeviceRecord, now: Long, onWithdraw: () -> Unit) {
    val consent = device.relayConsent
    val waiting = consent == null && device.pushPlan?.reasonCode == "relay-disabled"
    GroupedSection(
        stringResource(R.string.device_care_notifications),
        if (waiting) stringResource(R.string.device_care_relay_waiting) else null,
    ) {
        ValueRow(stringResource(R.string.device_care_transport), stringResource(notificationTransport(device.pushTransport)))
        consent?.let {
            val approved = stringResource(R.string.device_care_relay_approved, TimeFormat.relative(it.grantedAt, now))
            GroupedRow(
                stringResource(R.string.device_care_relay_allowed),
                listOfNotNull(it.appId.takeIf(String::isNotEmpty), approved).joinToString(" · "),
            )
            ActionRow(stringResource(R.string.common_ask, stringResource(R.string.device_care_withdraw)), danger = true, onClick = onWithdraw)
        }
    }
}

/** Names the exact version change of every device before asking for it. */
@Composable
internal fun UpdateDevicesDialog(devices: List<DeviceRecord>, target: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val c = OmTheme.colors
    val only = devices.singleOrNull()
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = {
            Text(
                if (only != null) {
                    stringResource(R.string.device_care_update_title, only.name, target)
                } else {
                    stringResource(R.string.device_care_update_many_title, devices.size, target)
                },
                color = c.textPrimary,
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                devices.forEach { device ->
                    val from = device.version ?: stringResource(R.string.device_care_update_unknown)
                    val offline = if (device.online == true) "" else " " + stringResource(R.string.device_care_update_offline)
                    val change = "${device.name}: $from → $target$offline"
                    Text(change, color = c.textPrimary, style = MaterialTheme.typography.bodyMedium)
                }
                Text(
                    withCode(stringResource(R.string.device_care_update_body, "`omnesis update`")),
                    color = c.textSecondary,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text(
                    stringResource(if (only != null) R.string.device_care_update_confirm else R.string.device_care_update_all_confirm),
                    color = c.accent,
                )
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.settings_cancel), color = c.textSecondary) } },
    )
}

/**
 * Names what revoking the device stops. A device that joined by signing in can also take the trust
 * in that sign-in with it, when the gateway lets this phone decide that.
 */
@Composable
internal fun RevokeDeviceDialog(
    device: DeviceRecord,
    signIn: TrustedSignIn?,
    onConfirm: (stopTrusting: TrustedSignIn?) -> Unit,
    onDismiss: () -> Unit,
) {
    val c = OmTheme.colors
    val review = remember(device) { revocationReview(device) }
    var stopTrusting by remember(device.id) { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(stringResource(R.string.device_care_revoke_title, device.name), color = c.textPrimary) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                val body = MaterialTheme.typography.bodyMedium
                Text(stringResource(R.string.device_care_revoke_body), color = c.textSecondary, style = body)
                if (review.connections.isNotEmpty()) {
                    val stops = if (review.connections.size == 1) R.string.device_care_revoke_stops_one else R.string.device_care_revoke_stops_many
                    Text(stringResource(stops), color = c.textSecondary, style = body)
                    review.connections.forEach {
                        val connection = "• " + listOfNotNull(it.name, it.label).joinToString(" — ")
                        Text(connection, color = c.textPrimary, style = body)
                    }
                    Text(stringResource(R.string.device_care_revoke_others), color = c.textSecondary, style = body)
                }
                if (!review.complete) Text(stringResource(R.string.device_care_revoke_incomplete), color = c.warning, style = body)
                if (signIn != null) {
                    val label = stringResource(signIn.label)
                    Row(
                        Modifier.fillMaxWidth()
                            .toggleable(value = stopTrusting, role = Role.Checkbox) { stopTrusting = it }
                            .heightIn(min = 48.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Checkbox(checked = stopTrusting, onCheckedChange = null)
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(stringResource(R.string.device_care_stop_trusting, label), color = c.textPrimary, style = body)
                            Text(stringResource(R.string.device_care_stop_trusting_hint, label), color = c.textMuted, style = body)
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onConfirm(signIn.takeIf { stopTrusting }) }) {
                Text(stringResource(R.string.device_care_revoke_confirm), color = c.danger)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.settings_cancel), color = c.textSecondary) } },
    )
}
