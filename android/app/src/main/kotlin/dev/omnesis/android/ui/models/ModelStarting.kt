// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.transport.dto.ModelsOverview

/**
 * Which capabilities have a model that was just chosen and is still loading. For its first
 * minute such a model counts as starting, not as unavailable. Mirrors the portal's
 * `model-starting.js`.
 */
internal class ModelStarting(private val now: () -> Long = System::currentTimeMillis) {
    private val chosen = mutableMapOf<String, Long>()

    fun chosen(role: String) {
        chosen[role] = now()
    }

    fun cleared(role: String) {
        chosen.remove(role)
    }

    fun roles(overview: ModelsOverview): Set<String> = chosen.filter { (role, since) ->
        val assignment = overview.inference.assignments[role]
        // A choice that leads to no model is broken, not loading.
        now() < since + START_MS && assignment?.kind != "unresolved" && ModelManagement.isConfigured(assignment) && !ModelManagement.isEnabled(assignment)
    }.keys

    companion object {
        /** How long a model just chosen may take to load before it counts as unavailable. */
        const val START_MS = 60_000L
    }
}
