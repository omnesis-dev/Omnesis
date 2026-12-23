// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.MAX_ACCESS_NAME_LENGTH
import dev.omnesis.android.ui.access.AccessChoice
import dev.omnesis.android.ui.access.AccessCopyBox
import dev.omnesis.android.ui.access.AccessDetailText
import dev.omnesis.android.ui.access.AccessLevelChoice
import dev.omnesis.android.ui.access.AccessOptions
import dev.omnesis.android.ui.access.AccessTextField
import dev.omnesis.android.ui.access.levelsForIntegrations
import dev.omnesis.android.ui.access.utf16Prefix

internal const val INTEGRATION_KIND = "integration"

/** What a pairing code is asked for: the kind of device and, for an integration, its name and access level. */
data class DevicePairingRequest(
    val kind: String,
    val name: String = "",
    /** The level an integration's questions are answered under; null refuses them until one is chosen. */
    val level: AccessLevelSummary? = null,
) {
    /** An integration is named for what it is. Every other kind names itself when it redeems the code. */
    val integrationName: String? get() = name.trim().takeIf { kind == INTEGRATION_KIND && it.isNotEmpty() }
    val integrationLevel: AccessLevelSummary? get() = level.takeIf { kind == INTEGRATION_KIND }
    val ready: Boolean get() = kind != INTEGRATION_KIND || integrationName != null
}

/** The levels the devices page offers integrations. It is given where the gateway takes that choice from this phone. */
class IntegrationAccess(
    /** Null until the levels are read. */
    val overview: AccessOverview? = null,
    val onChange: (DeviceRecord) -> Unit = {},
)

/** The two ways an integration's machine turns its code into a token: with the Omnesis CLI, then without it. */
internal fun integrationRedeemCommands(gatewayUrl: String, pairingCode: String): Pair<String, String> {
    val origin = gatewayUrl.trimEnd('/')
    return "omnesis devices redeem $pairingCode --gateway-url $origin --save ~/.config/omnesis/integration.token" to
        """
        curl -X POST $origin/devices/pair \
          -H 'Content-Type: application/json' \
          -d '{"pairingCode":"$pairingCode","kind":"integration"}'
        """.trimIndent()
}

/** The two things an integration's code is made with: its name, and the access level its questions are answered under. */
@Composable
internal fun IntegrationPairFields(request: DevicePairingRequest, overview: AccessOverview?, enabled: Boolean, change: (DevicePairingRequest) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        AccessTextField(request.name, { change(request.copy(name = utf16Prefix(it, MAX_ACCESS_NAME_LENGTH))) }, stringResource(R.string.access_pair_name), enabled = enabled)
        Text(
            stringResource(R.string.access_connect_level_heading),
            fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = OmTheme.colors.textSecondary, modifier = Modifier.padding(top = 8.dp),
        )
        AccessOptions {
            overview?.let(::levelsForIntegrations).orEmpty().forEach { level ->
                AccessLevelChoice(level, request.level?.id == level.id, enabled) { change(request.copy(level = level)) }
            }
            AccessChoice(stringResource(R.string.access_pair_level_later), null, request.level == null, enabled) { change(request.copy(level = null)) }
        }
        AccessDetailText(stringResource(R.string.access_integration_explanation))
    }
}

/** What to run where the integration runs, and the access level it answers under. */
@Composable
internal fun IntegrationRedeemSteps(gatewayUrl: String, pairingCode: String, levelName: String?, repaired: Boolean) {
    val (cli, http) = integrationRedeemCommands(gatewayUrl, pairingCode)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        AccessDetailText(stringResource(R.string.access_pair_redeem))
        AccessCopyBox(cli)
        AccessDetailText(stringResource(R.string.access_pair_redeem_http))
        AccessCopyBox(http)
        AccessDetailText(when {
            levelName == null -> stringResource(R.string.access_pair_no_level)
            repaired -> stringResource(R.string.access_pair_level_kept, levelName)
            else -> stringResource(R.string.access_pair_level_used, levelName)
        })
    }
}

/** An integration's access level on its device card, and the way to change it. */
@Composable
internal fun IntegrationLevelRow(device: DeviceRecord, access: IntegrationAccess) {
    val c = OmTheme.colors
    val levelId = device.accessLevelId
    val summary = when {
        levelId == null -> stringResource(R.string.access_integration_refused)
        access.overview == null -> "–"
        else -> levelsForIntegrations(access.overview).firstOrNull { it.id == levelId }?.name ?: stringResource(R.string.access_integration_level_lost)
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.access_connect_level_heading), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = c.textSecondary)
            Text(summary, fontSize = 14.sp, color = c.textPrimary)
        }
        TextButton(onClick = { access.onChange(device) }) { Text(stringResource(R.string.access_action_change), color = c.accent) }
    }
}
