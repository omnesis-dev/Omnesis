// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
enum BackendsPreviewData {
    static func backends() -> [ModelManagement.BackendRow] {
        ModelManagement.httpBackends(populatedOverview())
    }

    /// A handful of cloud-provider presets for the add-backend sheet. The ids
    /// match the real gateway preset ids (so `ProviderIcon` resolves the brand
    /// glyph); URLs/models are the documented defaults, not user data.
    static func presets() -> [ProviderPreset] {
        [
            ProviderPreset(
                id: "openai",
                name: "OpenAI",
                defaultUrl: "https://api.openai.com",
                knownModels: ["gpt-4o", "text-embedding-3-small"],
                capabilities: ["agent", "embed"]
            ),
            ProviderPreset(
                id: "groq",
                name: "Groq",
                defaultUrl: "https://api.groq.com/openai",
                knownModels: ["llama-3.3-70b-versatile"],
                capabilities: ["agent"]
            ),
            ProviderPreset(
                id: "together",
                name: "Together AI",
                defaultUrl: "https://api.together.xyz",
                capabilities: ["agent", "embed"]
            ),
            ProviderPreset(
                id: "google",
                name: "Google AI (Gemini)",
                defaultUrl: "https://generativelanguage.googleapis.com",
                apiPathPrefix: "/v1beta/openai",
                knownModels: ["gemini-2.5-flash"],
                capabilities: ["agent", "embed"]
            ),
        ]
    }

    /// Two provider rows — one configured, one not — exercising both states.
    /// Field spec mirrors the gateway's Anthropic spec (masked `apiKey` with a
    /// pattern). All sample data is invented per the privacy rule.
    static func credentials() -> [ModelCredentialEntry] {
        [
            ModelCredentialEntry(
                fileKey: "anthropic",
                providerType: "anthropic",
                providerName: "Anthropic",
                spec: CredentialSpec(fields: [
                    CredentialField(
                        name: "apiKey",
                        label: "API Key",
                        placeholder: "sk-ant-…",
                        secret: true,
                        pattern: "^sk-ant-[A-Za-z0-9_-]+$",
                        patternHint: "API keys start with sk-ant- followed by letters, numbers, dashes or underscores."
                    ),
                ]),
                configured: true
            ),
            ModelCredentialEntry(
                fileKey: "example-provider",
                providerType: "openai",
                providerName: "Example Provider",
                spec: CredentialSpec(fields: [
                    CredentialField(
                        name: "apiKey",
                        label: "API Key",
                        placeholder: "sk-example-…",
                        secret: true
                    ),
                ]),
                configured: false
            ),
        ]
    }

    static func populatedOverview() -> ModelsOverview {
        ModelsOverview(
            assignmentDisplays: [:],
            capabilities: ModelsPreviewData.capabilities,
            inference: InferenceOverview(
                backends: [
                    "deepseek": BackendStatus(
                        type: "http",
                        status: "ok",
                        url: "https://api.deepseek.com/v1",
                        models: ["example-embed-v1", "example-chat-v1"],
                        modelRoles: [
                            "example-embed-v1": ["embedder"],
                            "example-chat-v1": ["agent"],
                        ],
                        hasApiKey: true
                    ),
                    "northstar": BackendStatus(
                        type: "http",
                        status: "ok",
                        url: "https://ocr.example/v1",
                        models: ["dots-ocr", "llama-vision-8b"],
                        modelRoles: ["dots-ocr": ["ocr"], "llama-vision-8b": ["ocr", "agent"]],
                        hasApiKey: true
                    ),
                    "studio-local": BackendStatus(
                        type: "http",
                        status: "unreachable",
                        url: "http://192.0.2.10:8000/v1",
                        models: [],
                        hasApiKey: false
                    ),
                ],
                codex: CodexBackendStatus(
                    configured: true,
                    status: "ok",
                    loggedIn: true,
                    models: ["gpt-example-frontier"],
                    modelDetails: [
                        CodexModelStatus(
                            id: "gpt-example-frontier",
                            name: "GPT Example Frontier",
                            description: "Example Codex model.",
                            recommended: true
                        ),
                    ],
                    modelRoles: ["gpt-example-frontier": ["agent", "background-agent"]],
                    refreshedAt: "2026-07-03T12:00:00Z"
                ),
                assignments: [:]
            ),
            catalog: [],
            installed: [],
            presets: presets()
        )
    }

    static let codexSignedOut = CodexBackendStatus(
        configured: true,
        status: "unreachable",
        loggedIn: false,
        models: [],
        reason: "OpenAI login pending."
    )

    static let codexLogin = CodexLoginFlow(
        id: "flow_1",
        status: "pending",
        verificationUri: "https://auth.openai.com/codex/device",
        userCode: "ABCD-12345",
        expiresAt: "2026-07-03T12:15:00Z"
    )
}
#endif
