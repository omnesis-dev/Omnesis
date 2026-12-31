// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
enum ModelsPreviewData {
    static let capabilities: [CapabilityMeta] = [
        CapabilityMeta(
            role: "embedder",
            title: "Embedder",
            description: "Turns your documents into vectors so search can find things by meaning.",
            icon: "binary",
            section: "core"
        ),
        imageSearchCapability,
        imageDescriptionsCapability,
        CapabilityMeta(
            role: "agent",
            title: "Agent",
            description: "The conversational model that answers questions over your corpus.",
            icon: "bot",
            section: "cognition"
        ),
        CapabilityMeta(
            role: "privacy-reviewer",
            title: "Privacy reviewer",
            description: "Checks answers before sharing them. Uses the Agent model unless you choose another model here.",
            icon: "shield-check",
            fallbackRole: "agent"
        ),
        CapabilityMeta(
            role: "transcriber",
            title: "Transcriber",
            description: "Converts voice notes and audio into searchable text.",
            icon: "mic",
            section: "core"
        ),
        CapabilityMeta(
            role: "ocr",
            title: "OCR",
            description: "Reads text out of images and scanned PDFs.",
            icon: "scan-text",
            section: "core"
        ),
        CapabilityMeta(
            role: "background-agent",
            title: "Brain agent",
            description: "Handles background work when the Brain is enabled. Uses the Agent model by default.",
            icon: "bot",
            section: "cognition",
            fallbackRole: "agent"
        ),
        CapabilityMeta(
            role: "watch-compiler",
            title: "Watch compiler",
            description: "Turns requests into Watches. Uses the Agent model by default.",
            icon: "scan-search",
            section: "cognition",
            fallbackRole: "agent"
        ),
        CapabilityMeta(
            role: "watch-judge",
            title: "Watch judge",
            description: "Reviews evidence for Watches. Uses the Agent model by default.",
            icon: "scan-search",
            section: "cognition",
            fallbackRole: "agent"
        ),
        CapabilityMeta(
            role: "entailment-verifier",
            title: "Entailment verifier",
            description: "Checks memory claims against their evidence. Uses the Agent model by default.",
            icon: "shield-check",
            section: "cognition",
            fallbackRole: "agent"
        ),
        CapabilityMeta(
            role: "decision",
            title: "Decision model",
            description: "Answers typed questions about a document, such as whether an email is worth recording.",
            icon: "scale",
            section: "cognition",
            backendFamily: "typed-decision"
        ),
    ]

    static func overview(health: ModelHealth? = nil, reviewerOverride: Bool = false) -> ModelsOverview {
        var displays = assignmentDisplays()
        var assignments = inference().assignments
        for cap in capabilities where cap.defaultsToAgent {
            if reviewerOverride, cap.role == "privacy-reviewer" { continue }
            displays[cap.role] = displays["agent"]
            assignments[cap.role] = assignments["agent"]
        }
        return ModelsOverview(
            assignmentDisplays: displays,
            capabilities: capabilities,
            inference: InferenceOverview(
                backends: inference().backends, assignments: assignments, health: health
            ),
            catalog: catalog(),
            installed: [ManifestEntry(id: "nomic-embed-text-v1.5.Q8_0")],
            activeDownloads: activeDownloads(),
            presets: DecisionPreviewData.presets,
            decisionProviders: DecisionPreviewData.decisionProviders,
            modelControls: ["openai/gpt-example-frontier": PreviewMocks.modelReasoningControls],
            modelSettings: [
                "background-agent": ModelSettings(assignment: nil, values: ModelBehaviorValues()),
                "watch-compiler": ModelSettings(assignment: nil, values: ModelBehaviorValues()),
                "watch-judge": ModelSettings(assignment: nil, values: ModelBehaviorValues()),
                "entailment-verifier": ModelSettings(assignment: nil, values: ModelBehaviorValues()),
                "privacy-reviewer": ModelSettings(
                    assignment: reviewerOverride ? "codex/gpt-example-mini" : nil,
                    values: ModelBehaviorValues()
                ),
                "agent": ModelSettings(
                    assignment: "openai/gpt-example-frontier",
                    values: PreviewMocks.modelReasoningValues
                ),
            ]
        )
    }

    static func agentChoices(overridden: Bool) -> ModelsOverview {
        let base = overview(reviewerOverride: overridden)
        var displays = base.assignmentDisplays
        var assignments = base.inference.assignments
        var settings = base.modelSettings
        let roles = capabilities.filter { $0.role == "agent" || $0.defaultsToAgent }
        for cap in roles where cap.defaultsToAgent {
            displays[cap.role] = displays["privacy-reviewer"]
            assignments[cap.role] = assignments["privacy-reviewer"]
            settings[cap.role] = settings["privacy-reviewer"]
        }
        return ModelsOverview(
            assignmentDisplays: displays,
            capabilities: roles,
            inference: InferenceOverview(backends: base.inference.backends, codex: base.inference.codex, assignments: assignments),
            catalog: base.catalog,
            installed: base.installed,
            modelControls: base.modelControls,
            modelSettings: settings
        )
    }

    /// An ordinary role beside the Decision card of a gateway that predates
    /// decision models (no preset describes a decision API), so the read-only
    /// card sits in view next to a tappable one.
    static func overviewWithReadOnlyRole() -> ModelsOverview {
        let base = overview()
        return ModelsOverview(
            assignmentDisplays: base.assignmentDisplays,
            capabilities: base.capabilities.filter { ["agent", "decision"].contains($0.role) },
            inference: base.inference,
            catalog: base.catalog,
            installed: base.installed,
            activeDownloads: base.activeDownloads,
            presets: BackendsPreviewData.presets(),
            modelControls: base.modelControls,
            modelSettings: base.modelSettings
        )
    }

    static func overviewWithoutControls() -> ModelsOverview {
        let base = overview()
        return ModelsOverview(
            assignmentDisplays: base.assignmentDisplays,
            capabilities: base.capabilities,
            inference: base.inference,
            catalog: base.catalog,
            installed: base.installed,
            activeDownloads: base.activeDownloads,
            presets: base.presets,
            decisionProviders: base.decisionProviders,
            modelControls: [:],
            modelSettings: [
                "agent": ModelSettings(
                    assignment: "openai/gpt-example-frontier",
                    values: ModelBehaviorValues()
                ),
            ]
        )
    }

    private static func assignmentDisplays() -> [String: ModelDisplay] {
        [
            "embedder": ModelDisplay(
                providerId: "local",
                providerLabel: "Local",
                modelName: "nomic-embed-text-v1.5",
                available: true,
                configured: true
            ),
            "image-embedder": ModelDisplay(
                providerId: "http",
                providerLabel: "vLLM",
                modelName: "qwen3-vl-embedding-2b",
                available: true,
                configured: true
            ),
            "agent": ModelDisplay(
                providerId: "openai",
                providerLabel: "OpenAI",
                modelName: "GPT Example Frontier",
                available: true,
                configured: true
            ),
            "privacy-reviewer": ModelDisplay(
                providerId: "codex",
                providerLabel: "Codex",
                modelName: "GPT Example Mini",
                available: true,
                configured: true
            ),
            "ocr": ModelDisplay(
                providerId: "http",
                providerLabel: "Studio Northstar",
                modelName: "dots-ocr",
                available: false,
                configured: true
            ),
            "decision": ModelDisplay(
                providerId: "typesafe",
                providerLabel: "TypeSafe",
                modelName: "jev-example",
                available: true,
                configured: true
            ),
        ]
    }

    /// Apple Vision and Apple Speech, runnable unless an issue is named.
    static func nativeRuntimes(issue: String? = nil) -> [NativeRuntimeStatus] {
        [
            NativeRuntimeStatus(id: "apple-vision", role: "ocr", name: "Apple Vision", available: issue == nil, issue: issue),
            NativeRuntimeStatus(id: "apple-speech", role: "transcriber", name: "Apple Speech", available: issue == nil, issue: issue),
        ]
    }

    /// The same gateway running on a Mac.
    static func overviewOnMac(issue: String? = nil) -> ModelsOverview {
        ModelsOverview(
            assignmentDisplays: assignmentDisplays(),
            capabilities: capabilities,
            inference: InferenceOverview(
                backends: inference().backends,
                assignments: inference().assignments,
                nativeRuntimes: nativeRuntimes(issue: issue)
            ),
            catalog: catalog(),
            installed: []
        )
    }

    private static func inference() -> InferenceOverview {
        InferenceOverview(
            backends: [
                "openai": BackendStatus(
                    type: "http",
                    status: "ok",
                    url: "https://api.example.com/v1",
                    models: ["gpt-example-frontier"],
                    modelRoles: ["gpt-example-frontier": ["agent", "privacy-reviewer"]],
                    hasApiKey: true
                ),
                "northstar": BackendStatus(
                    type: "http",
                    status: "ok",
                    url: "http://example.local:9000/v1",
                    models: ["dots-ocr", "llama-vision-8b"],
                    modelRoles: [
                        "dots-ocr": ["ocr"],
                        "llama-vision-8b": ["ocr", "agent", "privacy-reviewer", "image-captioner"],
                    ],
                    hasApiKey: false
                ),
                "vllm": BackendStatus(
                    type: "http",
                    status: "ok",
                    url: "http://example.local:8000/v1",
                    models: ["llama-3.3-70b", "qwen-embed-0.6b", "qwen3-vl-embedding-2b"],
                    modelRoles: [
                        "llama-3.3-70b": ["agent", "privacy-reviewer"],
                        "qwen-embed-0.6b": ["embedder"],
                        "qwen3-vl-embedding-2b": ["embedder", "image-embedder"],
                    ],
                    hasApiKey: false
                ),
            ],
            codex: CodexBackendStatus(
                configured: true,
                status: "ok",
                loggedIn: true,
                models: ["gpt-example-frontier", "gpt-example-mini"],
                modelDetails: [
                    CodexModelStatus(
                        id: "gpt-example-frontier",
                        name: "GPT Example Frontier",
                        description: "Example Codex model.",
                        recommended: true
                    ),
                    CodexModelStatus(id: "gpt-example-mini", name: "GPT Example Mini"),
                ],
                modelRoles: [
                    "gpt-example-frontier": ["agent", "privacy-reviewer", "background-agent"],
                    "gpt-example-mini": ["agent", "privacy-reviewer", "background-agent"],
                ],
                refreshedAt: "2026-07-03T12:00:00Z"
            ),
            assignments: [
                "embedder": ResolvedAssignment(kind: "local", available: true),
                "image-embedder": ResolvedAssignment(kind: "http", available: true, model: "qwen3-vl-embedding-2b"),
                "agent": ResolvedAssignment(kind: "http", available: true),
                "privacy-reviewer": ResolvedAssignment(kind: "codex", available: true),
                "transcriber": ResolvedAssignment(kind: "unresolved"),
                "image-captioner": ResolvedAssignment(kind: "unresolved"),
                "ocr": ResolvedAssignment(kind: "http", available: false, reason: "Backend unreachable"),
                "decision": ResolvedAssignment(kind: "typesafe", available: true, model: "jev-example", hasApiKey: true),
            ]
        )
    }

    private static func catalog() -> [CatalogEntry] {
        [
            CatalogEntry(
                kind: "gguf",
                id: "nomic-embed-text-v1.5.Q8_0",
                name: "nomic-embed-text-v1.5",
                roles: ["embed"],
                sizeBytes: 274_000_000,
                minRamGb: 2,
                recommendedRamGb: 4,
                quant: "Q8_0",
                params: "137M",
                recommended: true
            ),
            CatalogEntry(
                kind: "gguf",
                id: "example-embed-v1.Q4_K_M",
                name: "example-embed-v1",
                roles: ["embed"],
                sizeBytes: 512_000_000,
                minRamGb: 8,
                recommendedRamGb: 12,
                quant: "Q4_K_M",
                params: "560M"
            ),
            CatalogEntry(
                kind: "gguf",
                id: "example-embed-large.Q8_0",
                name: "example-embed-large",
                roles: ["embed"],
                sizeBytes: 1_200_000_000,
                minRamGb: 4,
                quant: "Q8_0",
                params: "1.2B"
            ),
            CatalogEntry(
                kind: "anthropic-api",
                id: "anthropic/claude-sonnet-4-6",
                name: "Claude Sonnet 4.6",
                roles: ["agent"]
            ),
        ]
    }

    private static func activeDownloads() -> [ActiveDownload] {
        [
            ActiveDownload(
                downloadId: "dl-1",
                modelId: "example-embed-v1.Q4_K_M",
                filename: "example-embed-v1.Q4_K_M.gguf",
                progress: DownloadProgress(
                    downloadedBytes: 215_000_000,
                    totalBytes: 512_000_000,
                    speedBytesPerSec: 8_400_000,
                    etaMs: 35000
                ),
                startedAt: "2026-01-01T00:00:00Z"
            ),
        ]
    }

    static func systemInfo() -> SystemInfo {
        SystemInfo(totalRamGb: 16, freeRamGb: 6, modelsDirFreeGb: 40)
    }

    /// Invented "Recently used" entries for the picker preview/snapshot: an
    /// assign-type Codex model, an activate-type local model, and an
    /// incomplete entry (exercising the skip path — it renders nothing).
    static func recentEntries() -> [RecentModelEntry] {
        [
            RecentModelEntry(
                assignment: "codex/gpt-example-frontier",
                providerId: "codex",
                providerLabel: "Codex",
                modelName: "GPT Example Frontier",
                apply: RecentModelApply(type: "assign", value: "codex/gpt-example-frontier")
            ),
            RecentModelEntry(
                assignment: "local/northstar-chat-1b",
                providerId: "local",
                providerLabel: "Local",
                modelName: "Northstar Chat",
                apply: RecentModelApply(
                    type: "activate",
                    catalogId: "northstar-chat-1b",
                    catalogRole: "agent"
                )
            ),
            RecentModelEntry(
                assignment: "northstar/llama-vision-8b",
                providerId: "northstar",
                providerLabel: "Studio Northstar",
                modelName: "llama-vision-8b",
                apply: RecentModelApply(type: "assign", value: "northstar/llama-vision-8b")
            ),
            RecentModelEntry(
                assignment: "local/incomplete",
                providerId: "local",
                providerLabel: "Local",
                modelName: "",
                apply: RecentModelApply(type: "activate")
            ),
        ]
    }
}

@available(iOS 17.0, *)
extension ModelsPreviewData {
    static let imageSearchCapability = CapabilityMeta(
        role: "image-embedder",
        title: "Image search",
        description: """
        Finds photos and picture attachments by what they show. Reads the small copies your gateway keeps, with a model that \
        understands both pictures and words. Text search works the same with or without it.
        """,
        icon: "image",
        section: "core"
    )

    static let imageDescriptionsCapability = CapabilityMeta(
        role: "image-captioner",
        title: "Image descriptions",
        description: """
        Writes a short description of each photo and picture attachment, so text search and the assistant can use what it \
        shows. Reads the small copies your gateway keeps, with a chat model that understands pictures.
        """,
        icon: "captions",
        section: "core"
    )
}

@available(iOS 17.0, *)
#Preview("Models — Agent overrides") {
    NavigationStack {
        ModelsView(previewOverview: ModelsPreviewData.agentChoices(overridden: true))
            .environment(AppStore.preview())
    }
}

@available(iOS 17.0, *)
#Preview("ModelPickerSheet — privacy override") {
    ModelPickerSheet(
        cap: ModelsPreviewData.capabilities.first { $0.role == "privacy-reviewer" }!,
        overview: ModelsPreviewData.overview(reviewerOverride: true),
        system: ModelsPreviewData.systemInfo(),
        currentlyConfigured: true
    )
}

@available(iOS 17.0, *)
extension ModelsPreviewData {
    /// Every backend chosen for `roles` was removed: the choice stays, and resolves to nothing.
    static func withRemovedBackend(
        roles: [String],
        reason: String = "Unknown backend \"studio\" in assignment \"studio/small\"",
        reasonCode: String? = "service_removed"
    )
        -> ModelsOverview {
        let base = overview()
        var assignments = base.inference.assignments
        var displays = base.assignmentDisplays
        var settings = base.modelSettings
        for role in roles {
            assignments[role] = ResolvedAssignment(kind: "unresolved", reason: reason, reasonCode: reasonCode)
            displays[role] = ModelDisplay(providerId: "none", providerLabel: "", modelName: "", available: false, configured: false)
            settings[role] = ModelSettings(assignment: "studio/small", values: ModelBehaviorValues())
        }
        return ModelsOverview(
            assignmentDisplays: displays,
            capabilities: base.capabilities,
            inference: InferenceOverview(backends: base.inference.backends, codex: base.inference.codex, assignments: assignments),
            catalog: base.catalog,
            installed: base.installed,
            presets: base.presets,
            decisionProviders: base.decisionProviders,
            modelControls: base.modelControls,
            modelSettings: settings
        )
    }
}
#endif
