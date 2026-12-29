// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation

/// An invented gateway whose five models work through a library, are done with
/// it, or cannot run.
@available(iOS 17.0, *)
enum ModelPendingPreview {
    enum Scenario: CaseIterable {
        case working, idle
        /// Work waits for models that cannot run, and recordings for one to be chosen.
        case attention
    }

    /// A role with its model, the unit it counts and what waits for it.
    private struct Entry {
        let role: String
        let model: String
        let unit: ModelPending.Unit
        let waiting: Int
        var total: Int?
    }

    private static let models = [
        Entry(role: "embedder", model: "Qwen3-Embedding-0.6B", unit: .document, waiting: 1240, total: 98000),
        Entry(role: "image-embedder", model: "Qwen3-VL-Embedding-2B", unit: .picture, waiting: 5600, total: 9000),
        Entry(role: "image-captioner", model: "Qwen3-VL-8B-Instruct", unit: .picture, waiting: 7150, total: 9000),
        Entry(role: "transcriber", model: "whisper-large-v3-turbo", unit: .recording, waiting: 12),
        Entry(role: "ocr", model: "dots.ocr", unit: .file, waiting: 3),
    ]

    private static let stopped = "vLLM could not be reached."

    static func pending(_ scenario: Scenario) -> [ModelPending] {
        models.map { entry in
            let state: ModelPending.State = switch scenario {
            case .working: .working
            case .idle: .idle
            case .attention: entry.role == "transcriber" ? .off : .paused
            }
            return ModelPending(
                role: entry.role, state: state, pending: scenario == .idle ? 0 : entry.waiting, unit: entry.unit, total: entry.total
            )
        }
    }

    static func imageSearch(_ scenario: Scenario) -> ImageSearchStatus {
        ImageSearchStatus(
            state: scenario == .working ? .indexing : scenario == .idle ? .ready : .unavailable,
            model: "vllm/Qwen3-VL-Embedding-2B",
            images: 9000,
            embedded: scenario == .idle ? 9000 : 3400,
            bytes: 585_000_000,
            reason: scenario == .attention ? stopped : nil
        )
    }

    static func descriptions(_ scenario: Scenario) -> ImageCaptionsStatus {
        ImageCaptionsStatus(
            state: scenario == .working ? .describing : scenario == .idle ? .ready : .unavailable,
            described: scenario == .idle ? 9000 : 1850,
            images: 9000,
            reason: scenario == .attention ? stopped : nil,
            model: "vllm/Qwen3-VL-8B-Instruct",
            describeExisting: true,
            waiting: scenario == .idle ? 0 : 7150
        )
    }

    /// `without` is a role no model is chosen for.
    static func overview(_ scenario: Scenario, without: String? = nil) -> ModelsOverview {
        let runs = scenario != .attention
        var displays: [String: ModelDisplay] = [:]
        var assignments: [String: ResolvedAssignment] = [:]
        for entry in models {
            guard entry.role != without else {
                assignments[entry.role] = ResolvedAssignment(kind: "disabled")
                continue
            }
            displays[entry.role] = ModelDisplay(
                providerId: "http", providerLabel: "vLLM", modelName: entry.model, available: runs, configured: true
            )
            assignments[entry.role] = ResolvedAssignment(kind: "http", available: runs, reason: runs ? nil : stopped, model: entry.model)
        }
        let server = BackendStatus(
            type: "http",
            status: runs ? "ok" : "unreachable",
            url: "http://example.local:8000/v1",
            models: models.map(\.model),
            modelRoles: Dictionary(uniqueKeysWithValues: models.map { ($0.model, [$0.role]) }),
            hasApiKey: false
        )
        return ModelsOverview(
            assignmentDisplays: displays,
            capabilities: models.compactMap { entry in ModelsPreviewData.capabilities.first { $0.role == entry.role } },
            inference: InferenceOverview(backends: ["vllm": server], assignments: assignments),
            catalog: [],
            installed: []
        )
    }
}
#endif
