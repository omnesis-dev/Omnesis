// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.MonitorHeart
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material.icons.outlined.Timeline
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.LabFlags
import dev.omnesis.android.ui.settings.RowDivider
import javax.inject.Inject
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

/** The parts of the Debug area, in the order the hub lists them. */
enum class DebugSection(val route: String, val title: Int, val subtitle: Int, val icon: ImageVector) {
    Health("health", R.string.debug_health, R.string.debug_health_sub, Icons.Outlined.MonitorHeart),
    Calendar("calendar", R.string.debug_calendar, R.string.debug_calendar_sub, Icons.Outlined.CalendarMonth),
    Sql("sql", R.string.debug_sql, R.string.debug_sql_sub, Icons.Outlined.Code),
    Data("data", R.string.debug_data, R.string.debug_data_sub, Icons.Outlined.Storage),
    Activity("activity", R.string.debug_activity, R.string.debug_activity_sub, Icons.Outlined.Timeline),
    Brain("brain", R.string.debug_brain, R.string.debug_brain_sub, Icons.Outlined.Psychology),
    Watches("watches", R.string.debug_watches, R.string.debug_watches_sub, Icons.Outlined.NotificationsActive),
    Graph("graph", R.string.debug_graph, R.string.debug_graph_sub, Icons.Outlined.Hub),
}

/** The sections this gateway has something to show in: the Brain and Watches only once they are on. */
internal fun debugSections(experimental: Boolean, lab: LabFlags): List<DebugSection> =
    DebugSection.entries.filter {
        when (it) {
            DebugSection.Brain -> experimental && lab.brain
            DebugSection.Watches -> lab.watches
            else -> true
        }
    }

@HiltViewModel
class DebugHubViewModel @Inject constructor(session: SessionManager) : ViewModel() {
    val sections: StateFlow<List<DebugSection>> =
        combine(session.experimentalEnabled, session.lab, ::debugSections)
            .stateIn(viewModelScope, SharingStarted.Eagerly, debugSections(session.experimentalEnabled.value, session.lab.value))
}

@Composable
internal fun DebugHubScreen(nav: DebugNav, vm: DebugHubViewModel = hiltViewModel()) {
    val sections by vm.sections.collectAsStateWithLifecycle()
    DebugHubContent(sections, nav)
}

@Composable
internal fun DebugHubContent(sections: List<DebugSection>, nav: DebugNav) {
    DebugScaffold(stringResource(R.string.debug_title), nav.back) { padding ->
        LazyColumn(Modifier.fillMaxSize().padding(padding), contentPadding = PaddingValues(OmSpacing.lg)) {
            item {
                OmnesisCard(Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
                    sections.forEachIndexed { index, section ->
                        if (index > 0) RowDivider()
                        HubRow(section) { nav.open(debugRoute(section.route)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun HubRow(section: DebugSection, onClick: () -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 56.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.lg),
    ) {
        Icon(section.icon, contentDescription = null, tint = c.accent)
        Column(Modifier.weight(1f)) {
            Text(stringResource(section.title), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            Text(stringResource(section.subtitle), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        }
        Chevron()
    }
}
