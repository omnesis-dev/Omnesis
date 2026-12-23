// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.hilt.navigation.compose.hiltViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The screens under Settings, Gateway settings. [route] is the last part of each one's address. */
internal enum class GatewaySettingsScreen(val route: String) {
    INSTRUCTIONS("instructions"),
    STORAGE("storage"),
    CONNECTIVITY("connectivity"),
    SWEEPS("sweeps"),
    SEARCH_INDEX("search-index"),
    UPDATE("update"),
    CONFIGURATION("configuration"),
    STATISTICS("statistics"),
}

/** Where a gateway settings screen can lead besides its own pages. */
internal data class GatewaySettingsNavigation(
    val onBack: () -> Unit,
    val onOpenSettings: () -> Unit,
    val onOpenDevices: () -> Unit = {},
    val onOpenAccount: () -> Unit = {},
)

/** One gateway settings screen: what it read from the gateway, and one change at a time. */
abstract class GatewaySettingsViewModel<T : Any>(protected val session: SessionManager) : ViewModel() {
    private val resource = GatewaySettingsResource<T>()
    val state = resource.state

    protected abstract suspend fun read(client: GatewaySettingsClient): T

    suspend fun load() {
        val client = session.session?.gatewaySettings ?: return
        resource.load { read(client) }
    }

    fun retry() {
        viewModelScope.launch { load() }
    }

    protected fun perform(name: String, then: () -> Unit = {}, change: suspend (GatewaySettingsClient) -> T?) {
        val client = session.session?.gatewaySettings ?: return
        viewModelScope.launch { if (resource.perform(name) { change(client) }) then() }
    }
}

@HiltViewModel
class GatewaySettingsHomeViewModel @Inject constructor(session: SessionManager) : ViewModel() {
    val brain = session.lab.map { it.brain }.stateIn(viewModelScope, SharingStarted.Eagerly, session.lab.value.brain)
}

@Composable
internal fun GatewaySettingsHomeScreen(
    onBack: () -> Unit,
    onOpen: (GatewaySettingsScreen) -> Unit,
    vm: GatewaySettingsHomeViewModel = hiltViewModel(),
) {
    val brain by vm.brain.collectAsStateWithLifecycle()
    GatewaySettingsHomeContent(brain, onBack, onOpen)
}

/** What can be set on the gateway itself. */
@Composable
internal fun GatewaySettingsHomeContent(brain: Boolean, onBack: () -> Unit, onOpen: (GatewaySettingsScreen) -> Unit) {
    GatewaySettingsPage(stringResource(R.string.gateway_settings_gateway_settings), onBack) {
        Section {
            LinkRow(stringResource(R.string.gateway_settings_standing_instructions)) { onOpen(GatewaySettingsScreen.INSTRUCTIONS) }
            Divider()
            LinkRow(stringResource(R.string.gateway_settings_connectivity)) { onOpen(GatewaySettingsScreen.CONNECTIVITY) }
            Divider()
            LinkRow(stringResource(R.string.gateway_settings_storage)) { onOpen(GatewaySettingsScreen.STORAGE) }
            Divider()
            LinkRow(stringResource(R.string.gateway_settings_search_index)) { onOpen(GatewaySettingsScreen.SEARCH_INDEX) }
            if (brain) {
                Divider()
                LinkRow(stringResource(R.string.gateway_settings_sweeps)) { onOpen(GatewaySettingsScreen.SWEEPS) }
            }
        }
        Section {
            LinkRow(stringResource(R.string.gateway_settings_gateway_update)) { onOpen(GatewaySettingsScreen.UPDATE) }
            Divider()
            LinkRow(stringResource(R.string.gateway_settings_configuration)) { onOpen(GatewaySettingsScreen.CONFIGURATION) }
            Divider()
            LinkRow(stringResource(R.string.gateway_settings_installation_statistics)) { onOpen(GatewaySettingsScreen.STATISTICS) }
        }
    }
}

@Composable
internal fun GatewaySettingsScreenHost(screen: GatewaySettingsScreen, navigation: GatewaySettingsNavigation) = when (screen) {
    GatewaySettingsScreen.INSTRUCTIONS -> StandingInstructionsScreen(navigation)
    GatewaySettingsScreen.STORAGE -> StorageScreen(navigation)
    GatewaySettingsScreen.CONNECTIVITY -> ConnectivityScreen(navigation)
    GatewaySettingsScreen.SWEEPS -> SweepsScreen(navigation)
    GatewaySettingsScreen.SEARCH_INDEX -> SearchIndexScreen(navigation)
    GatewaySettingsScreen.UPDATE -> HostUpdateScreen(navigation)
    GatewaySettingsScreen.CONFIGURATION -> ConfigurationScreen(navigation)
    GatewaySettingsScreen.STATISTICS -> InstallationStatisticsScreen(navigation)
}
