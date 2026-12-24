// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.DoctorCheck
import dev.omnesis.android.transport.dto.DoctorCheckStatus
import dev.omnesis.android.transport.dto.DoctorReport
import dev.omnesis.android.ui.common.TimeFormat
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
private fun DeviceTone.color(): Color = when (this) {
    DeviceTone.Muted -> OmTheme.colors.textMuted
    DeviceTone.Active -> OmTheme.colors.accent
    DeviceTone.Warning -> OmTheme.colors.warning
    DeviceTone.Danger -> OmTheme.colors.danger
}

/** What needs knowing about a device; the explanations and the remedy only once its card is open. */
@Composable
internal fun DeviceNotices(notices: List<DeviceNotice>, expanded: Boolean, onUpdate: (() -> Unit)?) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        notices.forEach { notice ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.padding(top = 5.dp).size(6.dp).clip(CircleShape).background(notice.tone.color()))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(notice.title.show(), fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium, color = notice.tone.color())
                    if (expanded) {
                        notice.detail.forEach { Text(withCode(it.show()), fontSize = 12.sp, lineHeight = 16.sp, color = OmTheme.colors.textSecondary) }
                        if (notice.updateResolves && onUpdate != null) {
                            SectionAction(stringResource(R.string.device_care_update_now), onClick = onUpdate)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(
        text.uppercase(),
        fontSize = 10.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.6.sp,
        color = OmTheme.colors.textMuted,
    )
}

@Composable
private fun SectionAction(label: String, destructive: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    val c = OmTheme.colors
    TextButton(onClick = onClick, enabled = enabled, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 4.dp)) {
        Text(
            label,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = when {
                !enabled -> c.textMuted
                destructive -> c.danger
                else -> c.accent
            },
        )
    }
}

/** The latest health check of one device, and the button that asks for another. */
@Composable
internal fun DeviceHealth(entry: DeviceDoctorEntry, asking: Boolean, now: Long, onRun: () -> Unit) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            SectionTitle(stringResource(R.string.device_care_health_heading))
            if (entry.canRun) {
                val action = when (entry.state) {
                    DeviceDoctorState.NotRun -> R.string.device_care_health_run
                    DeviceDoctorState.Complete -> R.string.device_care_health_run_again
                    else -> R.string.device_care_health_retry
                }
                SectionAction(stringResource(action), enabled = !asking, onClick = onRun)
            }
        }
        healthLine(entry)?.let {
            val failed = entry.state == DeviceDoctorState.Failed || entry.state == DeviceDoctorState.Complete
            Text(withCode(it.show()), fontSize = 12.sp, lineHeight = 16.sp, color = if (failed) c.danger else c.textSecondary)
        }
        entry.report?.takeIf { entry.state == DeviceDoctorState.Complete }?.let { report ->
            entry.completedAt?.let { at -> runCatching { Instant.parse(at).toEpochMilli() }.getOrNull() }?.let {
                Text(stringResource(R.string.device_care_health_completed, TimeFormat.relative(it, now)), fontSize = 11.sp, color = c.textMuted)
            }
            DeviceHealthReport(report)
        }
    }
}

@Composable
private fun DeviceHealthReport(report: DoctorReport) {
    val c = OmTheme.colors
    val healthy = report.ok && report.summary.warnings == 0
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            if (healthy) {
                stringResource(R.string.device_care_health_healthy)
            } else {
                stringResource(R.string.device_care_health_problems, report.summary.errors, report.summary.warnings)
            },
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (!report.ok) c.danger else if (healthy) c.success else c.warning,
        )
        report.sections.forEach { (section, checks) ->
            Text(section, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = c.textMuted)
            checks.forEach { DeviceCheckRow(it) }
        }
    }
}

@Composable
private fun DeviceCheckRow(check: DoctorCheck) {
    val c = OmTheme.colors
    val (glyph, tint) = when (check.status) {
        DoctorCheckStatus.Pass -> "✓" to c.success
        DoctorCheckStatus.Warn -> "!" to c.warning
        DoctorCheckStatus.Fail -> "✕" to c.danger
        DoctorCheckStatus.NotApplicable -> "—" to c.textMuted
        DoctorCheckStatus.Unknown -> "?" to c.textMuted
    }
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(glyph, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Bold, color = tint, modifier = Modifier.size(width = 14.dp, height = 16.dp))
        Column(Modifier.weight(1f)) {
            Text(withCode(check.message), fontSize = 12.sp, lineHeight = 16.sp, color = c.textPrimary)
            check.hint?.let { Text(withCode(it), fontSize = 11.sp, lineHeight = 15.sp, color = c.textMuted) }
        }
    }
}

/** How a phone's notifications reach it, and the relay access its owner can take back. */
@Composable
internal fun DeviceNotifications(device: DeviceRecord, now: Long, onWithdraw: () -> Unit) {
    val c = OmTheme.colors
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        SectionTitle(stringResource(R.string.device_care_notifications))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(stringResource(R.string.device_care_transport), fontSize = 12.sp, color = c.textSecondary)
            Text(stringResource(notificationTransport(device.pushTransport)), fontSize = 12.sp, color = c.textPrimary)
        }
        val consent = device.relayConsent
        if (consent != null) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.device_care_relay_allowed), fontSize = 12.sp, color = c.textPrimary)
                    Text(
                        listOfNotNull(
                            consent.appId.takeIf(String::isNotEmpty),
                            stringResource(R.string.device_care_relay_approved, TimeFormat.relative(consent.grantedAt, now)),
                        ).joinToString(" · "),
                        fontSize = 11.sp,
                        color = c.textMuted,
                    )
                }
                SectionAction(stringResource(R.string.device_care_withdraw), destructive = true, onClick = onWithdraw)
            }
        } else if (device.pushPlan?.reasonCode == "relay-disabled") {
            Text(stringResource(R.string.device_care_relay_waiting), fontSize = 12.sp, lineHeight = 16.sp, color = c.textMuted)
        }
    }
}

/** The actions that reach several devices at once. */
@Composable
internal fun FleetActions(updatable: Int, healthOffered: Boolean, asking: Boolean, onUpdateAll: () -> Unit, onRunHealth: () -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (healthOffered) SectionAction(stringResource(R.string.device_care_health_run_all), enabled = !asking, onClick = onRunHealth)
        if (updatable > 0) SectionAction(stringResource(R.string.device_care_update_all, updatable), onClick = onUpdateAll)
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
                    style = MaterialTheme.typography.bodySmall,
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
                val body = MaterialTheme.typography.bodySmall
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
