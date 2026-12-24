// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import dev.omnesis.android.transport.dto.BackendDecisionStatus
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.CodexModelStatus
import dev.omnesis.android.transport.dto.CredentialField
import dev.omnesis.android.transport.dto.CredentialSpec
import dev.omnesis.android.transport.dto.InferenceOverview
import dev.omnesis.android.transport.dto.ModelCredentialEntry
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.ProviderPreset

/** Invented backends, for previews and screenshots. */
internal fun sampleBackendsOverview() = ModelsOverview(
    inference = InferenceOverview(
        backends = mapOf(
            "deepseek" to BackendStatus(
                type = "http",
                status = "ok",
                url = "https://api.deepseek.com/v1",
                models = listOf("example-embed-v1", "example-chat-v1"),
                modelRoles = mapOf(
                    "example-embed-v1" to listOf("embedder"),
                    "example-chat-v1" to listOf("agent", "privacy-reviewer"),
                ),
                hasApiKey = true,
            ),
            "northstar" to BackendStatus(
                type = "http",
                status = "ok",
                url = "https://ocr.example/v1",
                models = listOf("dots-ocr", "llama-vision-8b"),
                modelRoles = mapOf("dots-ocr" to listOf("ocr"), "llama-vision-8b" to listOf("ocr", "agent")),
                hasApiKey = true,
            ),
            "studio-local" to BackendStatus(
                type = "http",
                status = "unreachable",
                url = "http://192.0.2.10:8000/v1",
                models = emptyList(),
                hasApiKey = false,
            ),
            "fireworks" to BackendStatus(
                type = "http",
                status = "ok",
                url = "https://api.fireworks.ai/inference",
                models = listOf("accounts/fireworks/models/example-chat"),
                modelRoles = mapOf("accounts/fireworks/models/example-chat" to listOf("agent")),
                hasApiKey = true,
                preset = "fireworks",
                decision = BackendDecisionStatus(url = "https://api.fireworks.ai/inference/v1/systemone", hasApiKey = true),
            ),
            "ollaya" to BackendStatus(
                type = "http",
                status = "ok",
                hasApiKey = false,
                preset = "ollaya",
                decision = BackendDecisionStatus(url = "http://127.0.0.1:11435/v1/systemone", onHost = true),
            ),
        ),
        codex = CodexBackendStatus(
            configured = true,
            status = "ok",
            loggedIn = true,
            models = listOf("gpt-example-frontier"),
            modelDetails = listOf(
                CodexModelStatus(
                    id = "gpt-example-frontier",
                    name = "GPT Example Frontier",
                    description = "Example Codex model.",
                    recommended = true,
                ),
            ),
            modelRoles = mapOf("gpt-example-frontier" to listOf("agent", "background-agent")),
            refreshedAt = "2026-07-03T12:00:00Z",
        ),
    ),
    presets = samplePresets() + sampleDecisionPresets().filter { it.id == "fireworks" },
    decisionProviders = sampleDecisionPresets().filter { it.id == "ollaya" },
)

/**
 * A handful of cloud-provider presets for the add-backend grid. The ids match
 * the real gateway preset ids (so `ProviderIcon` resolves the brand glyph);
 * URLs/models are the documented defaults, not user data.
 */
internal fun samplePresets() = listOf(
    ProviderPreset(
        id = "openai",
        name = "OpenAI",
        defaultUrl = "https://api.openai.com",
        knownModels = listOf("gpt-4o", "text-embedding-3-small"),
        capabilities = listOf("agent", "embed"),
    ),
    ProviderPreset(
        id = "groq",
        name = "Groq",
        defaultUrl = "https://api.groq.com/openai",
        knownModels = listOf("llama-3.3-70b-versatile"),
        capabilities = listOf("agent"),
    ),
    ProviderPreset(
        id = "together",
        name = "Together AI",
        defaultUrl = "https://api.together.xyz",
        capabilities = listOf("agent", "embed"),
    ),
    ProviderPreset(
        id = "google",
        name = "Google AI (Gemini)",
        defaultUrl = "https://generativelanguage.googleapis.com",
        apiPathPrefix = "/v1beta/openai",
        knownModels = listOf("gemini-2.5-flash"),
        capabilities = listOf("agent", "embed"),
    ),
)

/**
 * The four verify states keyed by `VerifyTarget.id`, for the verify-states
 * screenshot — one target per state so a single detail render shows all four.
 */
internal fun sampleVerifyStates() = mapOf(
    "deepseek/example-embed-v1/embedder" to
        BackendsViewModel.VerifyState.Verdict(supported = true, detail = "embeddings endpoint · dim 1024"),
    "deepseek/example-chat-v1/agent" to
        BackendsViewModel.VerifyState.Verdict(supported = false, detail = "HTTP 404: model not found"),
    "deepseek/example-chat-v1/privacy-reviewer" to
        BackendsViewModel.VerifyState.Verifying,
    "northstar/llama-vision-8b/agent" to
        BackendsViewModel.VerifyState.Error("network error"),
)

/** The reachable "deepseek" backend row, for the backend-detail screenshots. */
internal fun sampleBackendDetailRow() =
    ModelManagement.httpBackends(sampleBackendsOverview()).first { it.key == "deepseek" }

/**
 * Two provider rows — one configured, one not — exercising both states. Field
 * spec mirrors the gateway's Anthropic spec (masked `apiKey` with a pattern).
 * All sample data is invented per the privacy rule.
 */
internal fun sampleCredentials() = listOf(
    ModelCredentialEntry(
        fileKey = "anthropic",
        providerType = "anthropic",
        providerName = "Anthropic",
        spec = CredentialSpec(
            fields = listOf(
                CredentialField(
                    name = "apiKey",
                    label = "API Key",
                    placeholder = "sk-ant-…",
                    secret = true,
                    pattern = "^sk-ant-[A-Za-z0-9_-]+$",
                    patternHint = "API keys start with sk-ant- followed by letters, numbers, dashes or underscores.",
                ),
            ),
        ),
        configured = true,
    ),
    ModelCredentialEntry(
        fileKey = "example-provider",
        providerType = "openai",
        providerName = "Example Provider",
        spec = CredentialSpec(
            fields = listOf(
                CredentialField(name = "apiKey", label = "API Key", placeholder = "sk-example-…", secret = true),
            ),
        ),
        configured = false,
    ),
)
