// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// The work waiting for each model: the list of models and each model's page,
/// in every state.
extension PreviewSnapshotTests {
    private func pendingList(_ scenario: ModelPendingPreview.Scenario, pending: [ModelPending], name: String) {
        snapshot(
            NavigationStack {
                ModelsContent(
                    overview: ModelPendingPreview.overview(scenario, without: scenario == .attention ? "transcriber" : nil),
                    imageSearch: ModelPendingPreview.imageSearch(scenario),
                    imageDescriptions: ModelPendingPreview.descriptions(scenario),
                    pending: pending
                )
                .background(Theme.bgPrimary.ignoresSafeArea())
                .navigationTitle("Models")
                .navigationBarTitleDisplayMode(.inline)
            }
            .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)),
            name: "model-pending-\(name)"
        )
    }

    private func pendingPage(
        _ role: String,
        _ scenario: ModelPendingPreview.Scenario,
        pending: ModelPending? = nil,
        without: String? = nil,
        name: String
    ) throws {
        let overview = ModelPendingPreview.overview(scenario, without: without)
        try snapshot(
            ModelPickerSheet(
                cap: XCTUnwrap(overview.capabilities.first { $0.role == role }),
                overview: overview,
                imageSearch: ModelPendingPreview.imageSearch(scenario),
                imageDescriptions: ModelPendingPreview.descriptions(scenario),
                pictureWork: PictureModelSections.serves(role)
                    ? PictureWork(descriptions: ModelPendingPreview.descriptions(scenario), older: [])
                    : nil,
                pending: pending ?? ModelPendingPreview.pending(scenario).first { $0.role == role },
                currentlyConfigured: overview.assignmentDisplays[role] != nil
            )
            .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)),
            name: "model-pending-\(name)"
        )
    }

    func testModelsListSaysWhatWaits() {
        for (scenario, name) in [
            (ModelPendingPreview.Scenario.working, "list-working"), (.idle, "list-idle"), (.attention, "list-attention"),
        ] {
            pendingList(scenario, pending: ModelPendingPreview.pending(scenario), name: name)
        }
        pendingList(.working, pending: [], name: "older-gateway")
    }

    func testModelPagesSayWhatWaits() throws {
        for (role, name) in [
            ("embedder", "embedder"), ("image-embedder", "image-search"), ("image-captioner", "descriptions"), ("ocr", "ocr"),
        ] {
            try pendingPage(role, .working, name: "\(name)-working")
            try pendingPage(role, .attention, name: "\(name)-paused")
            try pendingPage(role, .idle, name: "\(name)-idle")
        }
        try pendingPage(
            "embedder",
            .working,
            pending: ModelPending(role: "embedder", state: .working, pending: 1, unit: .document, total: 98000),
            name: "embedder-one"
        )
    }

    func testTranscriberPageSaysWhatWaits() throws {
        func recordings(_ state: ModelPending.State, _ count: Int) -> ModelPending {
            ModelPending(role: "transcriber", state: state, pending: count, unit: .recording)
        }
        try pendingPage("transcriber", .working, name: "transcriber-working")
        try pendingPage("transcriber", .attention, pending: recordings(.paused, 12), name: "transcriber-paused")
        try pendingPage("transcriber", .idle, name: "transcriber-idle")
        try pendingPage(
            "transcriber", .working, pending: recordings(.off, 12), without: "transcriber", name: "transcriber-no-model"
        )
        try pendingPage("transcriber", .working, pending: recordings(.off, 0), without: "transcriber", name: "transcriber-off")
    }
}
