// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.ui.common.ActionOutcome
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.watches.WatchConfirmDialog

/** How the last change of the switch for outside AI services is going. */
data class OutsideServicesChoice(val saving: Boolean = false, val failed: Boolean = false)

/**
 * Whether any work is given to a service outside the gateway's computer, including work this app
 * has no page for and a service that is unavailable now.
 */
internal val ModelsOverview.usesOutsideServices: Boolean
    get() = inference.assignments.any { (role, assignment) ->
        val backend = assignment.backendKey?.let { inference.backends[it]?.url }
        assignmentDisplays[role]?.configured == true &&
            assignment.kind !in setOf("local", "disabled", "unresolved", "replay") &&
            !(assignment.onHost ?: (backend != null && DecisionSetup.isOnHost(backend)))
    }

/**
 * The switch that lets AI services outside the library's computer receive information, for every
 * kind of work at once. A gateway that does not report the setting has no switch.
 */
@Composable
internal fun OutsideServicesSection(overview: ModelsOverview, choice: OutsideServicesChoice, onAllow: (Boolean) -> Unit) {
    val allowed = overview.inference.allowRemoteInference ?: return
    var asking by rememberSaveable { mutableStateOf(false) }
    GroupedSection(
        header = stringResource(R.string.outside_ai_section),
        footer = stringResource(R.string.outside_ai_footer),
        outcome = if (choice.failed) ActionOutcome(stringResource(R.string.outside_ai_save_failed), failed = true) else null,
    ) {
        ToggleRow(
            stringResource(R.string.outside_ai_title),
            allowed,
            enabled = !choice.saving,
            caption = stringResource(if (allowed) R.string.outside_ai_on else R.string.outside_ai_off),
        ) { allow -> if (allow && overview.usesOutsideServices) asking = true else onAllow(allow) }
    }
    if (asking) {
        WatchConfirmDialog(
            title = stringResource(R.string.outside_ai_confirm_title),
            message = stringResource(R.string.outside_ai_confirm_message),
            confirm = stringResource(R.string.outside_ai_allow),
            onConfirm = { asking = false; onAllow(true) },
            onDismiss = { asking = false },
            destructive = false,
        )
    }
}
