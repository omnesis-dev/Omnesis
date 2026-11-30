// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Fixtures for confidential inference: the Tinfoil preset, a verified
/// Tinfoil backend, and the agent role assigned to one of its models. Model
/// ids and the backend's model list are invented for previews and snapshots.
@available(iOS 17.0, *)
enum ConfidentialPreviewData {
    static let tinfoil = ProviderPreset(
        id: "tinfoil",
        name: "Tinfoil",
        defaultUrl: "https://inference.tinfoil.sh",
        knownModels: ["deepseek-v4-1-flash", "nomic-embed-text"],
        capabilities: ["agent", "embed", "decision"],
        decision: ProviderDecisionPreset(
            url: "https://inference.tinfoil.sh/v1/decisions",
            protocol: "openai-decisions",
            keyRequired: true,
            note: "Decisions run in the same verified enclaves as Tinfoil's other models."
        ),
        confidential: ConfidentialInferenceInfo(provider: "tinfoil")
    )

    /// The add-backend presets with Tinfoil first.
    static var presets: [ProviderPreset] {
        [tinfoil] + BackendsPreviewData.presets()
    }

    static let tinfoilBackend = BackendStatus(
        type: "http",
        status: "ok",
        url: "https://inference.tinfoil.sh/v1",
        models: ["deepseek-v4-1-flash", "nomic-embed-text"],
        modelRoles: [
            "deepseek-v4-1-flash": ["agent", "privacy-reviewer"],
            "nomic-embed-text": ["embedder"],
        ],
        hasApiKey: true,
        preset: "tinfoil",
        confidential: ConfidentialInferenceInfo(provider: "tinfoil", state: "verified")
    )

    static let agentDisplay = ModelDisplay(
        providerId: "tinfoil",
        providerLabel: "Tinfoil",
        modelName: "deepseek-v4-1-flash",
        available: true,
        configured: true,
        confidential: true
    )

    /// The Models overview with the agent on Tinfoil beside ordinary
    /// backends, and Tinfoil among the presets.
    static func overview() -> ModelsOverview {
        let base = ModelsPreviewData.overview()
        var displays = base.assignmentDisplays
        displays["agent"] = agentDisplay
        var backends = base.inference.backends
        backends["tinfoil"] = tinfoilBackend
        var assignments = base.inference.assignments
        assignments["agent"] = ResolvedAssignment(
            kind: "http",
            available: true,
            model: "deepseek-v4-1-flash",
            backendKey: "tinfoil"
        )
        return ModelsOverview(
            assignmentDisplays: displays,
            capabilities: base.capabilities,
            inference: InferenceOverview(
                backends: backends,
                codex: base.inference.codex,
                assignments: assignments
            ),
            catalog: base.catalog,
            installed: base.installed,
            presets: presets,
            decisionProviders: base.decisionProviders
        )
    }

    /// The Backends list: the confidential Tinfoil row beside ordinary ones.
    static func backendRows() -> [ModelManagement.BackendRow] {
        ModelManagement.httpBackends(overview())
    }

    /// "Recently used" with a confidential Tinfoil model first.
    static func recentEntries() -> [RecentModelEntry] {
        [
            RecentModelEntry(
                assignment: "tinfoil/deepseek-v4-1-flash",
                providerId: "tinfoil",
                providerLabel: "Tinfoil",
                modelName: "deepseek-v4-1-flash",
                confidential: true,
                apply: RecentModelApply(type: "assign", value: "tinfoil/deepseek-v4-1-flash")
            ),
        ] + ModelsPreviewData.recentEntries()
    }
}

@available(iOS 17.0, *)
#Preview("Confidential — add-backend presets") {
    AddBackendSheet(presets: ConfidentialPreviewData.presets)
        .environment(AppStore.preview())
        .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("Confidential — Models") {
    NavigationStack {
        ModelsContent(overview: ConfidentialPreviewData.overview())
            .background(Theme.bgPrimary.ignoresSafeArea())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Confidential — Backends") {
    NavigationStack {
        BackendsContent(backends: ConfidentialPreviewData.backendRows(), presets: ConfidentialPreviewData.presets)
            .background(Theme.bgPrimary.ignoresSafeArea())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Confidential — model picker") {
    ModelPickerSheet(
        cap: ModelsPreviewData.capabilities[1],
        overview: ConfidentialPreviewData.overview(),
        currentlyConfigured: true,
        previewSelectedBackend: nil,
        previewRecent: ConfidentialPreviewData.recentEntries()
    )
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Confidential — decision providers") {
    NavigationStack {
        DecisionProviderList(overview: ConfidentialPreviewData.overview())
    }
    .environment(AppStore.preview())
}
#endif
