// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.dto.InstallationStatistics
import dev.omnesis.android.transport.dto.SearchIndexStatus
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.text.NumberFormat
import javax.inject.Inject

@HiltViewModel
class InstallationStatisticsViewModel @Inject constructor(session: SessionManager) :
    GatewaySettingsViewModel<InstallationStatistics>(session) {
    override suspend fun read(client: GatewaySettingsClient) = client.installationStatistics()

    fun share(enabled: Boolean) = perform("statistics") { it.setInstallationStatistics(enabled) }
}

@Composable
internal fun InstallationStatisticsScreen(navigation: GatewaySettingsNavigation, vm: InstallationStatisticsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    ReadWhileShown { vm.load() }
    InstallationStatisticsContent(state, navigation, vm::retry, vm::share)
}

/** Whether the gateway shares its once-a-day installation statistics. */
@Composable
internal fun InstallationStatisticsContent(
    state: GatewaySettingsResource.State<InstallationStatistics>,
    navigation: GatewaySettingsNavigation,
    onRetry: () -> Unit = {},
    onShare: (Boolean) -> Unit = {},
) = GatewaySettingsPage(
    stringResource(R.string.gateway_settings_installation_statistics), "load the statistics setting", state, navigation.onBack, onRetry, navigation.onOpenSettings,
) { value ->
    Section {
        ToggleRow(
            stringResource(R.string.gateway_settings_share_installation_statistics),
            value.configuredEnabled ?: value.enabled,
            state.busy == null && value.forcedDisabled != true,
            onShare,
        )
        if (value.forcedDisabled == true) Note(stringResource(R.string.gateway_settings_the_gateways_environment_turns_this_off))
        WebLink(stringResource(R.string.gateway_settings_read_about_telemetry), "https://github.com/omnesis-dev/Omnesis/blob/main/TELEMETRY.md")
    }
    Note(stringResource(R.string.gateway_settings_once_a_day_your_gateway_shares_its))
    Note(stringResource(R.string.gateway_settings_your_personal_data_connected_accounts))
}

@HiltViewModel
class SearchIndexViewModel @Inject constructor(session: SessionManager) : GatewaySettingsViewModel<SearchIndexStatus>(session) {
    private val mutableStarted = MutableStateFlow(false)

    /** The gateway accepted the last rebuild asked for here. */
    val started = mutableStarted.asStateFlow()

    override suspend fun read(client: GatewaySettingsClient) = client.searchIndex()

    fun rebuild(immediate: Boolean) {
        mutableStarted.value = false
        perform("rebuild", then = { mutableStarted.value = true }) {
            it.rebuildSearchIndex(immediate)
            null
        }
    }
}

@Composable
internal fun SearchIndexScreen(navigation: GatewaySettingsNavigation, vm: SearchIndexViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val started by vm.started.collectAsStateWithLifecycle()
    ReadWhileShown(pause = { 5_000 }) { vm.load() }
    SearchIndexContent(state, started, navigation, vm::retry, vm::rebuild)
}

/** How far the search index is, and rebuilding it. */
@Composable
internal fun SearchIndexContent(
    state: GatewaySettingsResource.State<SearchIndexStatus>,
    started: Boolean,
    navigation: GatewaySettingsNavigation,
    onRetry: () -> Unit = {},
    onRebuild: (Boolean) -> Unit = {},
) {
    var immediate by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    GatewaySettingsPage(
        stringResource(R.string.gateway_settings_search_index), "load the search index", state, navigation.onBack, onRetry, navigation.onOpenSettings,
    ) { value ->
        Section {
            ValueRow(stringResource(R.string.gateway_settings_status), indexState(value))
            value.completion?.let {
                ShareBar(it)
                Note(NumberFormat.getPercentInstance().format(it))
            }
            value.totalGatewayDocs?.let { ValueRow(stringResource(R.string.gateway_settings_documents), number(it)) }
            value.totalIndexed?.let { ValueRow(stringResource(R.string.gateway_settings_indexed), number(it)) }
            value.totalIndexErrors?.takeIf { it > 0 }?.let { ValueRow(stringResource(R.string.gateway_settings_errors), number(it)) }
            value.model?.name?.let { ValueRow(stringResource(R.string.gateway_settings_embedding_model), it) }
        }
        value.indexVersions?.building?.let { building ->
            Section(stringResource(R.string.gateway_settings_new_index)) {
                building.percent?.let { ShareBar((it / 100).toFloat()) }
                val built = building.docsBuilt
                val total = building.docsTotal
                if (built != null && total != null) ValueRow(stringResource(R.string.gateway_settings_documents), stringResource(R.string.gateway_settings_of, number(built), number(total)))
                building.embedModel?.let { ValueRow(stringResource(R.string.gateway_settings_embedding_model), it) }
            }
        }
        Section(
            footer = stringResource(R.string.gateway_settings_graceful_search_stays_live_on_the),
        ) {
            ChoiceRow(
                stringResource(R.string.gateway_settings_how_to_switch),
                listOf(false, true),
                immediate,
                name = { if (it) stringResource(R.string.gateway_settings_hard_cutover) else stringResource(R.string.gateway_settings_graceful_recommended) },
                onSelect = { immediate = it },
            )
            ActionButton(stringResource(R.string.gateway_settings_rebuild_the_search_index), state.busy == null && value.enabled != false) { confirming = true }
            if (started) Note(stringResource(R.string.gateway_settings_the_rebuild_started), Tone.SUCCESS)
        }
    }
    if (confirming) {
        Confirm(
            stringResource(R.string.gateway_settings_rebuild_the_search_index_2),
            if (immediate) {
                stringResource(R.string.gateway_settings_search_by_meaning_stops_now_and_only)
            } else {
                stringResource(R.string.gateway_settings_every_document_is_read_again_by_the)
            },
            stringResource(R.string.gateway_settings_rebuild),
            danger = immediate,
            onDismiss = { confirming = false },
            onConfirm = { onRebuild(immediate) },
        )
    }
}

@Composable
private fun indexState(value: SearchIndexStatus): String = when (value.state) {
    "running" -> if ((value.completion ?: 1f) < 1f) stringResource(R.string.gateway_settings_indexing) else stringResource(R.string.gateway_settings_up_to_date)
    "spawning" -> stringResource(R.string.gateway_settings_starting)
    "model-missing" -> stringResource(R.string.gateway_settings_embedding_model_missing)
    "disabled" -> stringResource(R.string.gateway_settings_indexer_disabled)
    else -> if (value.enabled == false) stringResource(R.string.gateway_settings_indexer_disabled) else value.state ?: "–"
}
