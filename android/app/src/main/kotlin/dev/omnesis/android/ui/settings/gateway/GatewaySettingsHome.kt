// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.EventRepeat
import androidx.compose.material.icons.outlined.Lan
import androidx.compose.material.icons.outlined.ManageSearch
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material.icons.outlined.SystemUpdateAlt
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.GatewayNotices
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.GatewaySettingsClient
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.LinkRow
import javax.inject.Inject
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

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
class GatewaySettingsHomeViewModel @Inject constructor(private val session: SessionManager) : ViewModel() {
    val brain = session.lab.map { it.brain }.stateIn(viewModelScope, SharingStarted.Eagerly, session.lab.value.brain)
    internal val notices = session.gatewayNotices

    suspend fun load() {
        session.refreshStatus()
    }
}

@Composable
internal fun GatewaySettingsHomeScreen(
    onBack: () -> Unit,
    onOpen: (GatewaySettingsScreen) -> Unit,
    vm: GatewaySettingsHomeViewModel = hiltViewModel(),
) {
    val brain by vm.brain.collectAsStateWithLifecycle()
    val notices by vm.notices.collectAsStateWithLifecycle()
    ReadWhileShown { vm.load() }
    GatewaySettingsHomeContent(brain, onBack, onOpen, notices)
}

/** What can be set on the gateway itself. */
@Composable
internal fun GatewaySettingsHomeContent(
    brain: Boolean,
    onBack: () -> Unit,
    onOpen: (GatewaySettingsScreen) -> Unit,
    notices: GatewayNotices = GatewayNotices(),
) {
    GatewaySettingsPage(stringResource(R.string.gateway_settings_gateway_settings), onBack) {
        GroupedSection {
            LinkRow(stringResource(R.string.gateway_settings_standing_instructions), icon = Icons.Outlined.EditNote) { onOpen(GatewaySettingsScreen.INSTRUCTIONS) }
            LinkRow(stringResource(R.string.gateway_settings_connectivity), icon = Icons.Outlined.Lan) { onOpen(GatewaySettingsScreen.CONNECTIVITY) }
            NoticeRow(
                stringResource(R.string.gateway_settings_storage),
                Icons.Outlined.Storage,
                storageNotice(notices.storage),
                if (notices.storage == GatewayNotices.Storage.BLOCKED) OmTheme.colors.danger else OmTheme.colors.warning,
            ) { onOpen(GatewaySettingsScreen.STORAGE) }
            LinkRow(stringResource(R.string.gateway_settings_search_index), icon = Icons.Outlined.ManageSearch) { onOpen(GatewaySettingsScreen.SEARCH_INDEX) }
            if (brain) LinkRow(stringResource(R.string.gateway_settings_sweeps), icon = Icons.Outlined.EventRepeat) { onOpen(GatewaySettingsScreen.SWEEPS) }
        }
        GroupedSection {
            NoticeRow(
                stringResource(R.string.gateway_settings_gateway_update),
                Icons.Outlined.SystemUpdateAlt,
                updateNotice(notices),
                OmTheme.colors.accent,
            ) { onOpen(GatewaySettingsScreen.UPDATE) }
            LinkRow(stringResource(R.string.gateway_settings_installation_statistics), icon = Icons.Outlined.BarChart) { onOpen(GatewaySettingsScreen.STATISTICS) }
            LinkRow(
                stringResource(R.string.gateway_settings_advanced_configuration),
                stringResource(R.string.gateway_settings_advanced_configuration_caption),
                Icons.Outlined.Tune,
            ) { onOpen(GatewaySettingsScreen.CONFIGURATION) }
        }
    }
}

@Composable
private fun storageNotice(storage: GatewayNotices.Storage): String? = when (storage) {
    GatewayNotices.Storage.NORMAL -> null
    GatewayNotices.Storage.WARNING -> stringResource(R.string.gateway_settings_storage_almost_full)
    GatewayNotices.Storage.BLOCKED -> stringResource(R.string.gateway_settings_storage_sync_paused)
}

@Composable
private fun updateNotice(notices: GatewayNotices): String? =
    notices.update?.let { stringResource(R.string.gateway_settings_available_version, it) }

/** What waits on the gateway's settings pages, in one line; storage first, because it stops the sync. */
@Composable
internal fun gatewayNoticeText(notices: GatewayNotices): String? = when (notices.storage) {
    GatewayNotices.Storage.NORMAL -> updateNotice(notices)
    else -> stringResource(R.string.gateway_settings_storage) + ": " + storageNotice(notices.storage)
}

/** A row whose page has something waiting: the [notice] stands under its name, in [color]. */
@Composable
private fun NoticeRow(title: String, icon: ImageVector, notice: String?, color: Color, onClick: () -> Unit) = GroupedRow(
    title,
    notice,
    icon,
    captionColor = if (notice == null) null else color,
    opensPage = true,
    onClick = onClick,
)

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
