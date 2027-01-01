// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.transport.dto.AccessOverview
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.MAX_ACCESS_NAME_LENGTH
import dev.omnesis.android.transport.dto.PairingCertificatePin
import dev.omnesis.android.ui.access.AccessLevelPickRow
import dev.omnesis.android.ui.access.AgentCopyRow
import dev.omnesis.android.ui.access.levelsForIntegrations
import dev.omnesis.android.ui.access.utf16Prefix
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.PickRow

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

/**
 * The two ways an integration's machine turns its code into a token: with the Omnesis CLI, then without it where
 * [redeemByCurl] has a safe command.
 */
internal fun integrationRedeemCommands(gatewayUrl: String, pairingCode: String, pin: PairingCertificatePin? = null): Pair<String, String?> =
    "omnesis devices redeem $pairingCode --gateway-url ${gatewayUrl.trimEnd('/')} --save ~/.config/omnesis/integration.token${trustFlag(pin)}" to
        redeemByCurl(gatewayUrl, """{"pairingCode":"$pairingCode","kind":"integration"}""", pin)

/** The two things an integration's code is made with: its name, and the access level its questions are answered under. */
@Composable
internal fun IntegrationPairFields(request: DevicePairingRequest, overview: AccessOverview?, enabled: Boolean, change: (DevicePairingRequest) -> Unit) {
    GroupedSection {
        GroupedContent {
            GroupedTextField(
                stringResource(R.string.access_pair_name), request.name,
                { change(request.copy(name = utf16Prefix(it, MAX_ACCESS_NAME_LENGTH))) },
                enabled = enabled, prose = true,
            )
        }
    }
    GroupedSection(stringResource(R.string.access_connect_level_heading), stringResource(R.string.access_integration_explanation)) {
        overview?.let(::levelsForIntegrations).orEmpty().forEach { level ->
            AccessLevelPickRow(level, request.level?.id == level.id, enabled) { change(request.copy(level = level)) }
        }
        PickRow(stringResource(R.string.pair_level_later), request.level == null, enabled, stringResource(R.string.pair_level_later_help)) {
            change(request.copy(level = null))
        }
    }
}

/** What an integration's questions meet once it redeems its code. */
internal sealed interface IntegrationAnswers {
    data class Chosen(val level: String) : IntegrationAnswers
    data class Kept(val level: String) : IntegrationAnswers

    /** It keeps its level, whose name has not been read. */
    data object KeptUnread : IntegrationAnswers
    data object Refused : IntegrationAnswers
}

/**
 * [chosen] names the level a new integration's code was made with; [keptLevelId] is the one a repaired integration
 * holds. Questions are refused on no level, and on one that is gone or cannot answer. [overview] is null until the
 * levels are read.
 */
internal fun integrationAnswers(chosen: String?, keptLevelId: String?, overview: AccessOverview?): IntegrationAnswers = when {
    chosen != null -> IntegrationAnswers.Chosen(chosen)
    keptLevelId == null -> IntegrationAnswers.Refused
    overview == null -> IntegrationAnswers.KeptUnread
    else -> levelsForIntegrations(overview).firstOrNull { it.id == keptLevelId }?.let { IntegrationAnswers.Kept(it.name) }
        ?: IntegrationAnswers.Refused
}

/** What to run where the integration runs, and the access level it answers under. */
@Composable
internal fun IntegrationRedeemSteps(gatewayUrl: String, pairingCode: String, answers: IntegrationAnswers, pin: PairingCertificatePin? = null) {
    val (cli, http) = integrationRedeemCommands(gatewayUrl, pairingCode, pin)
    val outcome = when (answers) {
        is IntegrationAnswers.Chosen -> stringResource(R.string.access_pair_level_used, answers.level)
        is IntegrationAnswers.Kept -> stringResource(R.string.access_pair_level_kept, answers.level)
        IntegrationAnswers.KeptUnread -> stringResource(R.string.access_pair_level_keeps)
        IntegrationAnswers.Refused -> stringResource(R.string.pair_level_missing)
    }
    val note = pinNote(pin)?.show()
    PairingStepGroup(stringResource(R.string.pair_integration_redeem), if (http == null) listOfNotNull(note, outcome).joinToString("\n\n") else note) { AgentCopyRow(cli) }
    http?.let { PairingStepGroup(stringResource(R.string.pair_integration_http), outcome) { AgentCopyRow(it) } }
}

/** An integration's access level on its device's page, and the way to change it. */
@Composable
internal fun IntegrationLevelRow(device: DeviceRecord, access: IntegrationAccess) {
    val levelId = device.accessLevelId
    val summary = when {
        levelId == null -> stringResource(R.string.access_integration_refused)
        access.overview == null -> "–"
        else -> levelsForIntegrations(access.overview).firstOrNull { it.id == levelId }?.name ?: stringResource(R.string.access_integration_level_lost)
    }
    GroupedRow(
        stringResource(R.string.access_connect_level_heading),
        summary,
        trailing = {
            TextButton(onClick = { access.onChange(device) }) { Text(stringResource(R.string.access_action_change), color = OmTheme.colors.accent) }
        },
    )
}
