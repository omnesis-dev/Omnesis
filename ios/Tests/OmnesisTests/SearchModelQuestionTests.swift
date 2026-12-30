// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What is said before another search model prepares the library again.
final class SearchModelQuestionTests: XCTestCase {
    private func overview(url: String, using assignment: String? = nil) -> ModelsOverview {
        ModelsOverview(
            assignmentDisplays: assignment == nil ? [:] : [
                "embedder": ModelDisplay(
                    providerId: "northstar", providerLabel: "Studio Northstar", modelName: "embed-old", available: true, configured: true
                ),
            ],
            capabilities: [],
            inference: InferenceOverview(
                backends: ["northstar": BackendStatus(
                    type: "http",
                    status: "ok",
                    url: url,
                    models: ["embed-old", "embed-new"],
                    modelRoles: ["embed-old": ["embedder"], "embed-new": ["embedder"]],
                    hasApiKey: false
                )],
                assignments: [:]
            ),
            catalog: [],
            installed: []
        )
    }

    private func option(_ model: String) -> ModelManagement.PickerOption {
        ModelManagement.PickerOption(
            id: "northstar/\(model)",
            providerId: "northstar",
            label: model,
            detail: "Studio Northstar",
            apply: .assign(value: "northstar/\(model)")
        )
    }

    private func question(
        _ model: String, role: String = "embedder", url: String = "http://127.0.0.1:9000/v1", configured: Bool = true
    )
        -> ModelManagement.SearchModelQuestion? {
        ModelManagement.searchModelQuestion(
            option(model),
            capabilityRole: role,
            currentlyConfigured: configured,
            overview: overview(url: url, using: configured ? "embed-old" : nil)
        )
    }

    func testAnotherModelOnTheGatewaysMachineSaysTheLibraryIsPreparedAgain() throws {
        let asked = try XCTUnwrap(question("embed-new"))
        XCTAssertEqual(asked.title, "Use embed-new?")
        XCTAssertEqual(
            asked.message,
            "Omnesis prepares everything in your library again for this model. Search keeps working while it does."
        )
    }

    func testAnotherModelElsewhereAlsoNamesWhoReceivesTheDocuments() throws {
        let asked = try XCTUnwrap(question("embed-new", url: "https://ai.example/v1"))
        XCTAssertEqual(asked.title, "Send information to ai.example?")
        XCTAssertTrue(asked.message.hasPrefix("ai.example receives your documents"), asked.message)
        XCTAssertTrue(asked.message.contains("in your library again"), asked.message)
    }

    func testAFirstModelElsewhereOnlyNamesWhoReceivesTheDocuments() throws {
        let asked = try XCTUnwrap(question("embed-new", url: "https://ai.example/v1", configured: false))
        XCTAssertFalse(asked.message.contains("again"), asked.message)
    }

    func testNothingIsAskedWhenNothingChangesOrLeaves() {
        XCTAssertNil(question("embed-old"), "the model in use")
        XCTAssertNil(question("embed-new", configured: false), "a first model on the gateway's machine")
        XCTAssertNil(question("embed-new", role: "agent"), "another role")
    }
}
