// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.transport.dto.BackendConfidentialStatus
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.ConfidentialPreset
import dev.omnesis.android.transport.dto.ModelBehaviorSettings
import dev.omnesis.android.transport.dto.ModelDisplay
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ProviderPreset
import dev.omnesis.android.transport.dto.RecentModelApply
import dev.omnesis.android.transport.dto.RecentModelEntry
import dev.omnesis.android.transport.dto.ResolvedAssignment

/*
 * Invented confidential-inference fixtures: a Tinfoil preset, a verified
 * Tinfoil backend, and a model assignment and recent entry on it. Endpoints
 * use reserved example domains; nothing here comes from a real installation.
 */

internal fun tinfoilPreset() = ProviderPreset(
    id = "tinfoil",
    name = "Tinfoil",
    kind = "cloud",
    defaultUrl = "https://inference.example.com",
    knownModels = listOf("deepseek-v4-1-flash", "nomic-embed-text"),
    capabilities = listOf("agent", "embed"),
    confidential = ConfidentialPreset(provider = "tinfoil"),
)

internal fun tinfoilBackend() = BackendStatus(
    type = "http",
    status = "ok",
    url = "https://inference.example.com/v1",
    models = listOf("deepseek-v4-1-flash", "nomic-embed-text"),
    modelRoles = mapOf(
        "deepseek-v4-1-flash" to listOf("agent", "privacy-reviewer", "background-agent"),
        "nomic-embed-text" to listOf("embedder"),
    ),
    hasApiKey = true,
    preset = "tinfoil",
    confidential = BackendConfidentialStatus(provider = "tinfoil", state = "verified"),
)

/** The add-backend grid with Tinfoil among the ordinary presets. */
internal fun confidentialPresets() = listOf(tinfoilPreset()) + samplePresets()

/** The backends list with a confidential Tinfoil backend beside the ordinary ones. */
internal fun confidentialBackendsOverview(): ModelsOverview {
    val base = sampleBackendsOverview()
    return base.copy(
        inference = base.inference.copy(backends = mapOf("tinfoil" to tinfoilBackend()) + base.inference.backends),
        presets = confidentialPresets(),
    )
}

/** The models screen with the Agent capability assigned to a model on the Tinfoil backend. */
internal fun confidentialModelsOverview(): ModelsOverview {
    val base = sampleModelsOverview()
    return base.copy(
        assignmentDisplays = base.assignmentDisplays + mapOf(
            "agent" to ModelDisplay(
                "tinfoil", "Tinfoil", "deepseek-v4-1-flash", available = true, configured = true, confidential = true,
            ),
        ),
        inference = base.inference.copy(
            backends = base.inference.backends + ("tinfoil" to tinfoilBackend()),
            assignments = base.inference.assignments + ("agent" to ResolvedAssignment("http", available = true)),
        ),
        presets = confidentialPresets(),
        modelSettings = base.modelSettings + ("agent" to ModelBehaviorSettings(assignment = "tinfoil/deepseek-v4-1-flash")),
    )
}

/** A confidential recent choice beside an ordinary one. */
internal fun confidentialRecentModels() = listOf(
    RecentModelEntry(
        assignment = "tinfoil/deepseek-v4-1-flash",
        providerId = "tinfoil",
        providerLabel = "Tinfoil",
        modelName = "deepseek-v4-1-flash",
        apply = RecentModelApply(type = "assign", value = "tinfoil/deepseek-v4-1-flash"),
        confidential = true,
    ),
    RecentModelEntry(
        assignment = "northstar/llama-vision-8b",
        providerId = "northstar",
        providerLabel = "Studio Northstar",
        modelName = "llama-vision-8b",
        apply = RecentModelApply(type = "assign", value = "northstar/llama-vision-8b"),
    ),
)
