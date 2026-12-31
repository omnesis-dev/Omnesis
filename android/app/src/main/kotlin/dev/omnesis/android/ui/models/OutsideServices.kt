// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import android.icu.text.ListFormatter
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.ui.common.ActionOutcome
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.ToggleRow
import dev.omnesis.android.ui.watches.WatchConfirmDialog
import java.net.URI

/** How the last change of the switch for outside AI services is going. */
data class OutsideServicesChoice(val saving: Boolean = false, val failed: Boolean = false)

private val STAYS_INSIDE = setOf("local", "disabled", "unresolved", "replay")

/**
 * The services outside the gateway's computer that work is given to, each named once, including for
 * work this app has no page for and a service that is unavailable now. A server the owner added
 * without a known provider is named by its host.
 */
internal val ModelsOverview.outsideServices: List<String>
    get() {
        val listed = capabilities.map { it.role }
        val roles = listed + (inference.assignments.keys - listed.toSet()).sorted()
        return roles.mapNotNull(::outsideService).distinct()
    }

private fun ModelsOverview.outsideService(role: String): String? {
    val assignment = inference.assignments[role]?.takeIf { it.kind !in STAYS_INSIDE } ?: return null
    val display = assignmentDisplays[role]?.takeIf { it.configured } ?: return null
    val url = assignment.backendKey?.let { inference.backends[it]?.url }
    if (assignment.onHost ?: (url != null && DecisionSetup.isOnHost(url))) return null
    val typesafe = inference.typesafe?.takeIf { assignment.kind == "typesafe" && it.selfHosted }
    return when {
        typesafe != null -> hostOf(typesafe.url) ?: display.providerLabel
        assignment.kind == "http" && display.providerId == "http" -> hostOf(url) ?: assignment.backendKey ?: display.providerLabel
        else -> display.providerLabel
    }
}

private fun hostOf(url: String?): String? = url?.let { runCatching { URI(it.trim()).host }.getOrNull() }

/**
 * The switch that lets AI services outside the library's computer receive information, for every
 * kind of work at once. A gateway that does not report the setting has no switch.
 */
@Composable
internal fun OutsideServicesSection(overview: ModelsOverview, choice: OutsideServicesChoice, onAllow: (Boolean) -> Unit) {
    val allowed = overview.inference.allowRemoteInference ?: return
    val services = overview.outsideServices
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
        ) { allow -> if (allow && services.isNotEmpty()) asking = true else onAllow(allow) }
    }
    if (asking) {
        WatchConfirmDialog(
            title = stringResource(R.string.outside_ai_confirm_title),
            message = stringResource(
                if (services.size == 1) R.string.outside_ai_confirm_one else R.string.outside_ai_confirm_many,
                ListFormatter.getInstance(LocalConfiguration.current.locales[0]).format(services),
            ),
            confirm = stringResource(R.string.outside_ai_allow),
            onConfirm = { asking = false; onAllow(true) },
            onDismiss = { asking = false },
            destructive = false,
        )
    }
}
