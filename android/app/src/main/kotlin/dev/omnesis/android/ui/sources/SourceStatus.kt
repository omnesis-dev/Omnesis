// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.severityGlyph
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.pill

/** The states that are themselves what is wrong with a source. */
private val PROBLEM_STATES = setOf("error", "needs-auth", "auth-expiring", "stale", "rate-limited")

/** How a source is doing: its state, and when it last synced where that says more. */
@Composable
internal fun sourceStatusText(syncState: String, paused: Boolean, lastSyncAt: String?): String {
    val state = if (paused) "paused" else syncState
    val label = sourceStateLabel(state)
    val ago = formatTimeAgo(lastSyncAt)
    return when {
        ago == null || state == "syncing" || state == "historical" -> label
        state == "synced" || state == "completed" || state == "idle" -> stringResource(R.string.source_detail_synced, ago)
        else -> "$label · ${stringResource(R.string.source_detail_last_synced, ago)}"
    }
}

/**
 * The one line a source has in a list, with its colour: what is wrong when something is, else how it is doing, and how
 * much of it can be searched while that is not all of it. The source's own page has the rest.
 */
@Composable
internal fun sourceRowStatus(row: SourceRowUi): Pair<String, Color> {
    val problem = row.worstNotice?.takeIf { !row.paused && it.severity >= NoticeSeverity.WARNING }
    val stateColor = OmTheme.colors.pill(row.syncState, row.paused).foreground
    val (text, color) = when {
        row.needsReconnecting -> stringResource(R.string.source_state_needs_reconnecting) to OmTheme.colors.warning
        !row.paused && row.syncState in PROBLEM_STATES -> sourceStateLabel(row.syncState) to stateColor
        problem != null -> problem.title to severityGlyph(problem.severity).second
        else -> sourceStatusText(row.syncState, row.paused, row.lastSyncAt.takeUnless { row.paused }) to stateColor
    }
    val percent = row.percentIndexed?.takeIf { it < 100 } ?: return text to color
    return "$text · ${stringResource(R.string.source_detail_searchable, percent.toInt())}" to color
}

/** A sync state in words; one this build does not know is shown as sent. */
@Composable
private fun sourceStateLabel(state: String): String = when (state) {
    "syncing" -> R.string.source_state_syncing
    "synced", "completed" -> R.string.source_state_synced
    "error" -> R.string.source_state_error
    "needs-auth" -> R.string.source_state_needs_sign_in
    "auth-expiring" -> R.string.source_state_expiring
    "stale" -> R.string.source_state_stale
    "rate-limited" -> R.string.source_state_rate_limited
    "paused" -> R.string.source_state_paused
    "idle", "" -> R.string.source_state_idle
    "historical" -> R.string.source_state_historical
    else -> null
}?.let { stringResource(it) } ?: state
