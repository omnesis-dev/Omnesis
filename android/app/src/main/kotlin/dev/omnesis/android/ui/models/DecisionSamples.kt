// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.transport.dto.BackendDecisionStatus
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.DecisionModelOption
import dev.omnesis.android.transport.dto.DecisionUrlParam
import dev.omnesis.android.transport.dto.ModelDisplay
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ProviderDecisionPreset
import dev.omnesis.android.transport.dto.ProviderPreset
import dev.omnesis.android.transport.dto.ResolvedAssignment

/** A decision API with the given wire details; the sample presets below build theirs from it. */
private fun sampleWire(
    url: String,
    models: List<DecisionModelOption>,
    keyRequired: Boolean = true,
    protocol: String = "systemone",
    keyUrl: String? = null,
    note: String? = null,
    urlParams: List<DecisionUrlParam> = emptyList(),
) = ProviderDecisionPreset(
    url = url, protocol = protocol, keyRequired = keyRequired, keyUrl = keyUrl, note = note, urlParams = urlParams, models = models,
)

private fun presetModels(vararg ids: String) = ids.map { DecisionModelOption(it, source = "preset") }

/**
 * Presets with a decision API: servers on this machine, providers that serve
 * OpenAI-compatible and decision models with one key, TypeSafe built in, and
 * decision-only hosted APIs.
 */
internal fun sampleDecisionPresets() = listOf(
    ProviderPreset(
        id = "ollaya", name = "Ollaya", kind = "local", capabilities = listOf("decision"),
        decision = sampleWire(
            "http://127.0.0.1:11435/v1/systemone", presetModels("kev", "laya", "d1"), keyRequired = false,
            note = "Runs open decision models on this machine. Pull a model with `ollaya pull <model>` first.",
        ),
    ),
    ProviderPreset(
        id = "ollama", name = "Ollama", kind = "local", capabilities = listOf("decision"),
        decision = sampleWire(
            "http://127.0.0.1:11434/v1/systemone", presetModels("d3:4b", "tev1:4b"), keyRequired = false,
            note = "Ollama serves decision models too. Pull a model with `ollama pull <model>` first.",
        ),
    ),
    ProviderPreset(
        id = "fireworks", name = "Fireworks AI", kind = "cloud", modelsDevId = "fireworks-ai",
        defaultUrl = "https://api.fireworks.ai/inference", capabilities = listOf("agent", "embed", "decision"),
        decision = sampleWire(
            "https://api.fireworks.ai/inference/v1/systemone", presetModels("accounts/fireworks/models/rune"),
            keyUrl = "https://app.fireworks.ai/settings/users/api-keys",
        ),
    ),
    ProviderPreset(
        id = "openrouter", name = "OpenRouter", kind = "cloud", defaultUrl = "https://openrouter.ai/api",
        capabilities = listOf("agent", "decision"),
        decision = sampleWire(
            "https://openrouter.ai/api/v1/systemone",
            listOf(
                DecisionModelOption("typesafe/jev-1.14", contextTokens = 32_000, inputCostPerMillion = 0.1, source = "models.dev"),
                DecisionModelOption("liquid/d1.1", contextTokens = 128_000, inputCostPerMillion = 0.02, source = "models.dev"),
            ),
            keyUrl = "https://openrouter.ai/keys", note = "One key for most hosted decision models.",
        ).copy(modelsDevId = "openrouter"),
    ),
    ProviderPreset(
        id = "typesafe", name = "TypeSafe", kind = "cloud", builtIn = "typesafe", capabilities = listOf("decision"),
        decision = sampleWire(
            "https://api.typesafe.ai/v1/systemone", presetModels("jev-1.14.0", "jev-1.13.0"),
            keyUrl = "https://console.typesafe.ai/keys", note = "Jev, the model every decision threshold was tuned on.",
        ),
    ),
    ProviderPreset(
        id = "cloudflare", name = "Cloudflare Workers AI", kind = "cloud", capabilities = listOf("decision"),
        decision = sampleWire(
            "https://api.cloudflare.com/client/v4/accounts/{account}/ai/run",
            listOf(
                DecisionModelOption("@cf/cloudflare/clef-flash", contextTokens = 128_000, inputCostPerMillion = 0.011, source = "preset"),
                DecisionModelOption("@cf/cloudflare/clef", contextTokens = 128_000, source = "preset"),
            ),
            protocol = "workers-ai", keyUrl = "https://dash.cloudflare.com/profile/api-tokens",
            note = "Workers AI shortens long text to fit Clef's context without saying so.",
            urlParams = listOf(DecisionUrlParam("account", "Account ID", "0123456789abcdef0123456789abcdef")),
        ).copy(modelsDevId = "cloudflare-workers-ai"),
    ),
    ProviderPreset(
        id = "perplexity", name = "Perplexity", kind = "cloud", capabilities = listOf("decision"),
        decision = sampleWire(
            "https://api.perplexity.ai/v1/decisions", presetModels("pplx-decider-flash-v1.2", "pplx-decider-v1.2"),
            keyUrl = "https://www.perplexity.ai/account/api/keys",
        ),
    ),
)

/**
 * The sample overview with decision presets, the Decision model on a local
 * Ollaya server's `kev` (a backend with only a decision API), and a Fireworks backend set up for chat whose preset also offers
 * decision models.
 */
internal fun sampleDecisionOverview(): ModelsOverview {
    val base = sampleModelsOverview()
    val ollaya = BackendStatus(
        type = "http",
        status = "ok",
        hasApiKey = false,
        preset = "ollaya",
        decision = BackendDecisionStatus(
            url = "http://127.0.0.1:11435/v1/systemone",
            onHost = true,
        ),
    )
    val fireworks = BackendStatus(
        type = "http",
        status = "ok",
        url = "https://api.fireworks.ai/inference",
        models = listOf("accounts/fireworks/models/example-chat"),
        modelRoles = mapOf("accounts/fireworks/models/example-chat" to listOf("agent")),
        hasApiKey = true,
        preset = "fireworks",
    )
    return base.copy(
        presets = base.presets + sampleDecisionPresets().filter { it.hasOpenAiApi },
        decisionProviders = sampleDecisionPresets().filter { !it.hasOpenAiApi },
        assignmentDisplays = base.assignmentDisplays +
            (DecisionSetup.ROLE to ModelDisplay("ollaya", "Ollaya", "kev", available = true, configured = true)),
        inference = base.inference.copy(
            backends = base.inference.backends + mapOf("ollaya" to ollaya, "fireworks" to fireworks),
            assignments = base.inference.assignments + (
                DecisionSetup.ROLE to ResolvedAssignment(
                    "decision", available = true, model = "kev", backendKey = "ollaya", hasApiKey = false,
                )
            ),
        ),
    )
}
