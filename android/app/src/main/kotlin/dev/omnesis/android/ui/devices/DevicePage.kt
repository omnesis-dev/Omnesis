// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceEnrollmentRecord
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.ManagedInstallation
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.DisclosureRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.StatusLine
import dev.omnesis.android.ui.common.TimeFormat
import dev.omnesis.android.ui.common.ValueRow
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsPage
import dev.omnesis.android.ui.settings.gateway.Note
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone
import dev.omnesis.android.ui.settings.gateway.WaitingRow

/** One paired device: how it is doing, what needs the owner, and what can be done with it. */
@Composable
internal fun DevicePage(
    device: DeviceRecord,
    /** Null until they were read, which happens once Advanced opens. */
    tokens: Loadable<List<TokenRecord>>?,
    /** The device backing the current app session. */
    isThis: Boolean = false,
    /** How the last action on this device ended. */
    answer: DevicesViewModel.Notice? = null,
    /** The device's latest health check; null when the gateway has none to give. */
    health: DeviceDoctorEntry? = null,
    /** A health check is being asked for, so no other can be. */
    asking: Boolean = false,
    /** The program that depends on this device staying paired. */
    managed: ManagedInstallation? = null,
    /** Null when the gateway would not command this device to update. */
    onUpdate: (() -> Unit)? = null,
    /** The version an update brings the device to. */
    updateTarget: String? = null,
    onRunHealth: () -> Unit = {},
    onWithdrawRelay: () -> Unit = {},
    onLoadTokens: () -> Unit = {},
    onRevokeDevice: () -> Unit = {},
    onForgetDevice: () -> Unit = {},
    onRepairDevice: () -> Unit = {},
    onRevokeToken: (String) -> Unit = {},
    /** Opens Advanced from the start. */
    advanced: Boolean = false,
    /** The instant relative times ("just now", "5m ago") are measured from. */
    now: Long = System.currentTimeMillis(),
    /** Given where this phone may choose an integration's access level. */
    integrationAccess: IntegrationAccess? = null,
    onBack: () -> Unit = {},
) = GatewaySettingsPage(stringResource(R.string.document_device), onBack) {
    DeviceHeader(device, isThis, now)
    Problems(device, answer, updateTarget, onUpdate)
    // A revoked integration keeps its row only to be taken off its level.
    if (integrationAccess != null && device.kind == INTEGRATION_KIND && (!device.revoked || device.accessLevelId != null)) {
        GroupedSection { IntegrationLevelRow(device, integrationAccess) }
    }
    health?.let { DeviceHealth(it, asking = asking, now = now, onRun = onRunHealth) }
    if (device.isPhone) DeviceNotifications(device, now = now, onWithdraw = onWithdrawRelay)

    val offered = DeviceActions.menu(device, isThis, keptPaired = managed != null)
    val perform = { action: DeviceAction ->
        when (action) {
            DeviceAction.Repair -> onRepairDevice()
            DeviceAction.Revoke -> onRevokeDevice()
            DeviceAction.Forget -> onForgetDevice()
        }
    }
    offered.filter { !it.action.destructive }.let { everyday ->
        val why = when {
            everyday.all { it.enabled } -> null
            isThis -> stringResource(R.string.device_repair_this)
            else -> stringResource(R.string.device_repair_offline)
        }
        DeviceActionGroup(everyday, why, perform)
    }
    AdvancedGroup(device, tokens, isThis, now, advanced, onLoadTokens, if (managed == null) onRevokeToken else null)
    DeviceActionGroup(offered.filter { it.action.destructive }, managed?.let { managedReason(it).show() }, perform)
}

@Composable
private fun DeviceActionGroup(items: List<DeviceMenuItem>, footer: String?, perform: (DeviceAction) -> Unit) {
    if (items.isEmpty()) return
    GroupedSection(footer = footer) {
        items.forEach { item ->
            ActionRow(
                stringResource(R.string.common_ask, stringResource(item.action.title)),
                danger = item.action.destructive,
                enabled = item.enabled,
            ) { perform(item.action) }
        }
    }
}

// --- What it is ------------------------------------------------------------

@Composable
private fun DeviceHeader(device: DeviceRecord, isThis: Boolean, now: Long) {
    val c = OmTheme.colors
    val identity = listOfNotNull(
        DeviceKindMeta.label(device.kind),
        device.capabilities?.agentIntegration?.let { agentHarnessLabel(it.harness) }
            ?: device.capabilities?.hostname?.takeIf { it.isNotBlank() && it != device.name },
        device.version?.takeIf { !device.revoked && it.isNotBlank() },
    ).joinToString(" · ")
    val joined = device.enrollment?.let(::deviceJoinLabel)?.let { stringResource(it) }
    PageHeader(device.name, detail = listOfNotNull(identity, joined).joinToString("\n")) {
        val color = when {
            device.revoked -> c.danger
            isThis || device.online == true -> c.success
            else -> c.textSecondary
        }
        StatusLine(DeviceGrouping.statusLine(device, isCurrent = isThis, now = now).show(), color)
    }
}

/** How a device joined, in the words the Devices screen uses, or null when it was paired with a code or QR. */
internal fun deviceJoinLabel(enrollment: DeviceEnrollmentRecord): Int? = when (enrollment.method) {
    // A device that joined by signing in reads the same whatever the sign-in was.
    "automatic" -> R.string.device_joined_account
    "approved" -> R.string.device_approved
    else -> null
}

private fun agentHarnessLabel(harness: String): String = when (harness.lowercase()) {
    "openclaw" -> "OpenClaw"
    "hermes" -> "Hermes"
    else -> harness
}

// --- What needs the owner --------------------------------------------------

@Composable
private fun Problems(device: DeviceRecord, answer: DevicesViewModel.Notice?, updateTarget: String?, onUpdate: (() -> Unit)?) {
    val notices = deviceNotices(device)
    val behind = !device.revoked && device.versionState == "behind"
    if (answer == null && notices.isEmpty() && !behind && onUpdate == null) return
    GroupedSection {
        answer?.let { AnswerRow(it) }
        notices.forEach { DeviceNoticeRow(it) }
        if (behind) {
            val why = if (device.isPhone) R.string.device_behind_app else R.string.device_behind
            val step = device.version?.takeIf { onUpdate != null && it.isNotEmpty() && updateTarget != null }?.let { "$it → $updateTarget" }
            GroupedRow(
                stringResource(R.string.device_update_available),
                step ?: stringResource(why),
                trailing = onUpdate?.let { ask ->
                    { TextButton(onClick = ask) { Text(stringResource(R.string.device_update_short), color = OmTheme.colors.accent) } }
                },
            )
        } else {
            onUpdate?.let { ActionRow(stringResource(R.string.device_update_ask), onClick = it) }
        }
    }
}

/** How an action on a device ended. */
@Composable
internal fun AnswerRow(answer: DevicesViewModel.Notice) =
    GroupedContent(Modifier.testTag("devices.answer")) {
        Note(answer.text, if (answer.ok) Tone.SUCCESS else Tone.DANGER)
    }

// --- Advanced --------------------------------------------------------------

@Composable
private fun AdvancedGroup(
    device: DeviceRecord,
    tokens: Loadable<List<TokenRecord>>?,
    isThis: Boolean,
    now: Long,
    open: Boolean,
    onLoadTokens: () -> Unit,
    /** Null where another program needs the device's tokens. */
    onRevokeToken: ((String) -> Unit)?,
) = GroupedSection {
    DisclosureRow(stringResource(R.string.gateway_settings_advanced), initiallyOpen = open) {
        LaunchedEffect(tokens == null) { if (tokens == null) onLoadTokens() }
        ValueRow(stringResource(R.string.device_paired), TimeFormat.relative(device.pairedAt, now))
        ValueRow(
            stringResource(R.string.device_last_activity),
            when {
                isThis -> stringResource(R.string.device_activity_now)
                else -> device.lastSeenAt?.let { TimeFormat.relative(it, now) } ?: stringResource(R.string.device_activity_none)
            },
        )
        connectionPathLabel(device)?.let { ValueRow(stringResource(R.string.device_connection), stringResource(it)) }
        CopyRow(device.id, stringResource(R.string.device_id))
        when (tokens) {
            null, Loadable.Loading -> WaitingRow(stringResource(R.string.device_tokens_loading))
            is Loadable.Error -> NoteRow(stringResource(R.string.device_tokens_failed), Tone.WARNING)
            is Loadable.Content -> {
                if (tokens.value.isEmpty()) NoteRow(stringResource(R.string.device_no_tokens))
                tokens.value.forEach { TokenRow(it, now, onRevokeToken) }
                // A revoked device can take no new token, so it gets no pointer at all.
                if (!device.revoked) GroupedContent { CodeNote(stringResource(R.string.device_tokens_cli)) }
            }
        }
    }
}

/** How the device reaches the gateway, in one word; null when the gateway does not say, or says something newer. */
internal fun connectionPathLabel(device: DeviceRecord): Int? = when (device.connectionPath.takeIf { !device.revoked }) {
    "local" -> R.string.connection_local
    "relay" -> R.string.connection_remote
    "reconnecting" -> R.string.connection_reconnecting
    else -> null
}

@Composable
internal fun CodeNote(text: String) =
    Text(withCode(text), style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)

@Composable
private fun TokenRow(token: TokenRecord, now: Long, onRevoke: ((String) -> Unit)?) {
    val c = OmTheme.colors
    val used = token.lastUsedAt?.let { stringResource(R.string.device_token_used, TimeFormat.relative(it, now)) }
        ?: stringResource(R.string.device_token_never)
    Row(
        Modifier.padding(start = OmSpacing.lg, end = OmSpacing.xs).padding(vertical = OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
            Text(
                token.name?.takeIf(String::isNotBlank) ?: stringResource(R.string.device_token_unnamed),
                style = MaterialTheme.typography.bodyLarge,
                color = c.textPrimary,
            )
            Text(
                stringResource(R.string.device_token_created, TimeFormat.relative(token.createdAt, now)) + " · " + used,
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
            )
            if (token.scopes.isNotEmpty()) ScopeChipRow(token.scopes)
        }
        onRevoke?.let {
            TextButton(onClick = { it(token.id) }, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.device_care_revoke_confirm), color = c.danger)
            }
        }
    }
}

/** What a token may do, in the gateway's own scope names (`read`, `admin`, `write:<type>`, …). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ScopeChipRow(scopes: List<String>) {
    val c = OmTheme.colors
    FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        scopes.forEach { scope ->
            val admin = scope == "admin" || scope.startsWith("admin:")
            Text(
                scope,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                color = if (admin) c.accentHover else c.textSecondary,
                modifier = Modifier
                    .clip(RoundedCornerShape(OmRadius.small))
                    .background(if (admin) c.accent.copy(alpha = 0.15f) else c.bgTertiary)
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
    }
}

@Preview(name = "Device · computer")
@Composable
private fun DevicePagePreview() = OmnesisTheme(darkTheme = true) {
    DevicePage(
        DeviceRecord(id = "dev-studio", name = "Studio Desktop", kind = "collector", pairedAt = 1L, online = true, version = "0.9.2", versionState = "behind"),
        tokens = Loadable.Content(emptyList()),
        onUpdate = {},
        advanced = true,
    )
}
