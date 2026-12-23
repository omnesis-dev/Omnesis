// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavType
import androidx.navigation.compose.composable
import androidx.navigation.navArgument
import dev.omnesis.android.transport.dto.debug.DebugStore

/** The Debug area's first screen, one level under Settings. Its sections sit beneath it. */
internal const val DEBUG_ROUTE = "debug"

internal fun debugRoute(section: String): String = "$DEBUG_ROUTE/$section"

internal fun debugTableRoute(store: DebugStore, table: String): String =
    "${debugRoute(DebugSection.Data.route)}/${store.key}/${Uri.encode(table)}"

/** The SQL screen, ready to run [sql] against [store]. */
internal fun debugSqlRoute(store: DebugStore, sql: String): String =
    "${debugRoute(DebugSection.Sql.route)}?store=${store.key}&sql=${Uri.encode(sql)}"

internal fun debugWatchRoute(id: String): String = "${debugRoute(DebugSection.Watches.route)}/${Uri.encode(id)}"

internal fun brainRoute(section: BrainSection, id: String? = null): String =
    listOfNotNull(debugRoute(DebugSection.Brain.route), section.route, id?.let(Uri::encode)).joinToString("/")

internal fun brainRoute(page: String): String = "${debugRoute(DebugSection.Brain.route)}/$page"

internal fun brainTranscriptRoute(fileName: String): String =
    "${debugRoute(DebugSection.Brain.route)}/$TRANSCRIPTS/${Uri.encode(fileName)}"

internal const val MORNING_BRIEF = "morning-brief"
internal const val WOULD_PUSH = "would-push"
private const val TRANSCRIPTS = "transcripts"
private val idArgument = listOf(navArgument("id") { type = NavType.StringType })

/** Every Debug screen. */
internal fun NavGraphBuilder.debugScreens(nav: DebugNav) {
    composable(DEBUG_ROUTE) { DebugHubScreen(nav) }
    composable(debugRoute(DebugSection.Health.route)) { DebugHealthScreen(nav) }
    composable(debugRoute(DebugSection.Calendar.route)) { DebugCalendarScreen(nav) }
    composable(
        "${debugRoute(DebugSection.Sql.route)}?store={store}&sql={sql}",
        arguments = listOf("store", "sql").map { name ->
            navArgument(name) {
                type = NavType.StringType
                nullable = true
                defaultValue = null
            }
        },
    ) { DebugSqlScreen(nav) }
    composable(debugRoute(DebugSection.Data.route)) { DebugDataScreen(nav) }
    composable("${debugRoute(DebugSection.Data.route)}/{store}/{table}") { DebugTableScreen(nav) }
    composable(debugRoute(DebugSection.Activity.route)) { DebugActivityScreen(nav) }
    composable(debugRoute(DebugSection.Graph.route)) { DebugGraphScreen(nav) }

    section(DebugSection.Watches, nav) { DebugWatchesScreen(nav) }
    section(DebugSection.Watches, nav, "{id}") { DebugWatchScreen(nav) }

    section(DebugSection.Brain, nav) { BrainOverviewScreen(nav) }
    BrainSection.entries.forEach { part ->
        section(DebugSection.Brain, nav, part.route) { BrainPart(part, nav) }
    }
    section(DebugSection.Brain, nav, "${BrainSection.Runs.route}/{id}") { BrainRunScreen(nav) }
    section(DebugSection.Brain, nav, "$TRANSCRIPTS/{id}") { BrainTranscriptScreen(nav) }
    section(DebugSection.Brain, nav, "${BrainSection.Knowledge.route}/{id}") { BrainKnowledgeNodeScreen(nav) }
    section(DebugSection.Brain, nav, MORNING_BRIEF) { BrainMorningBriefScreen(nav) }
    section(DebugSection.Brain, nav, WOULD_PUSH) { BrainWouldPushScreen(nav) }
    section(DebugSection.Brain, nav, "${BrainSection.Observations.route}/{id}") { BrainObservationScreen(nav) }
    section(DebugSection.Brain, nav, "${BrainSection.Maintenance.route}/{id}") { BrainBatchScreen(nav) }
    section(DebugSection.Brain, nav, "${BrainSection.Decisions.route}/{id}") { BrainDecisionScreen(nav) }
}

@Composable
private fun BrainPart(part: BrainSection, nav: DebugNav) = when (part) {
    BrainSection.Runs -> BrainRunsScreen(nav)
    BrainSection.Knowledge -> BrainKnowledgeScreen(nav)
    BrainSection.Observations -> BrainObservationsScreen(nav)
    BrainSection.Maintenance -> BrainMaintenanceScreen(nav)
    BrainSection.Decisions -> BrainDecisionsScreen(nav)
    BrainSection.History -> BrainHistoryScreen(nav)
    BrainSection.Spend -> BrainSpendScreen(nav)
    BrainSection.Interest -> BrainInterestScreen(nav)
    BrainSection.Calibration -> BrainCalibrationScreen(nav)
    BrainSection.Notes -> BrainNotesScreen(nav)
}

/** A screen of a [section] the owner can switch off, which closes when they do. */
private fun NavGraphBuilder.section(section: DebugSection, nav: DebugNav, path: String? = null, screen: @Composable () -> Unit) {
    composable(
        listOfNotNull(debugRoute(section.route), path).joinToString("/"),
        arguments = if (path?.contains("{id}") == true) idArgument else emptyList(),
    ) {
        val offered by hiltViewModel<DebugHubViewModel>().sections.collectAsStateWithLifecycle()
        if (section in offered) screen() else LaunchedEffect(Unit) { nav.back() }
    }
}
