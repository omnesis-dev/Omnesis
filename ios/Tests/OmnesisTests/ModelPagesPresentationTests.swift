// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
@testable import Omnesis
import XCTest

/// What the rows of the Models and Backends pages say.
@available(iOS 17.0, *)
final class ModelPagesPresentationTests: XCTestCase {
    private let ocr = CapabilityMeta(role: "ocr", title: "OCR", description: "", icon: "ocr")

    private func overview(
        assignment: ResolvedAssignment?,
        display: ModelDisplay? = nil,
        health: ModelHealth? = nil,
        settings: [String: ModelSettings] = [:]
    )
        -> ModelsOverview {
        ModelsOverview(
            assignmentDisplays: display.map { ["ocr": $0] } ?? [:],
            capabilities: [ocr],
            inference: InferenceOverview(backends: [:], assignments: assignment.map { ["ocr": $0] } ?? [:], health: health),
            catalog: [],
            installed: [],
            modelSettings: settings
        )
    }

    private let display = ModelDisplay(
        providerId: "northstar", providerLabel: "northstar", modelName: "scan-1", available: true, configured: true
    )

    func testAWorkingCapabilityNamesItsProviderAndModel() {
        let status = ModelManagement.capabilityStatus(
            ocr, overview: overview(assignment: ResolvedAssignment(kind: "http", available: true), display: display)
        )
        XCTAssertEqual(status.state, .on)
        XCTAssertEqual(status.model, "northstar · scan-1")
        XCTAssertNil(status.reason)
    }

    func testAnUnavailableModelGivesTheGatewaysReason() {
        let assignment = ResolvedAssignment(kind: "http", available: false, reason: "Backend unreachable")
        let status = ModelManagement.capabilityStatus(ocr, overview: overview(assignment: assignment, display: display))
        XCTAssertEqual(status.state, .warn)
        XCTAssertEqual(status.reason, "Backend unreachable")
    }

    func testAModelThatKeepsFailingNeedsAttentionWhileAvailable() {
        let warning = ModelHealthWarning(
            role: "ocr",
            assignment: "northstar/scan-1",
            consecutiveFailures: 4,
            firstFailedAt: 0,
            lastFailedAt: 0,
            category: "timeout",
            message: "Timed out"
        )
        let status = ModelManagement.capabilityStatus(ocr, overview: overview(
            assignment: ResolvedAssignment(kind: "http", available: true), display: display, health: ModelHealth(warnings: [warning])
        ))
        XCTAssertEqual(status.state, .warn)
    }

    func testAnUnsetCapabilityNamesNoModel() {
        let status = ModelManagement.capabilityStatus(
            ocr, overview: overview(assignment: ResolvedAssignment(kind: "disabled"), display: display)
        )
        XCTAssertEqual(status.state, .off)
        XCTAssertNil(status.model)
    }

    func testOnlyAChosenModelIsPicked() {
        let option = ModelManagement.PickerOption(
            id: "northstar/scan-1", providerId: "northstar", label: "scan-1", detail: "", apply: .assign(value: "northstar/scan-1")
        )
        let assignment = ResolvedAssignment(kind: "http", available: true)
        func picked(_ settings: [String: ModelSettings]) -> Bool {
            ModelManagement.isPicked(
                option,
                capabilityRole: "ocr",
                overview: overview(assignment: assignment, display: display, settings: settings)
            )
        }
        let none = ModelBehaviorValues()
        XCTAssertTrue(picked(["ocr": ModelSettings(assignment: "northstar/scan-1", values: none)]))
        XCTAssertFalse(picked(["ocr": ModelSettings(assignment: nil, values: none)]), "the capability only inherits it")
        XCTAssertFalse(picked(["ocr": ModelSettings(assignment: "northstar/scan-2", values: none)]))
        XCTAssertTrue(picked([:]), "an older gateway sends no saved assignments")
    }

    func testLocalModelsAreAssignedByTheirOwnPrefix() {
        func option(_ provider: String) -> ModelManagement.PickerOption {
            .init(
                id: "x",
                providerId: provider,
                label: "x",
                detail: "",
                apply: .activate(catalogId: "nomic", catalogRole: "embedder", capabilityRole: "embedder")
            )
        }
        XCTAssertEqual(ModelManagement.assignment(of: option("local")), "local/nomic")
        XCTAssertEqual(ModelManagement.assignment(of: option("anthropic")), "nomic")
    }

    func testHostKeepsAPortAndDropsThePath() {
        XCTAssertEqual(ModelManagement.displayHost("http://127.0.0.1:8080/v1"), "127.0.0.1:8080")
        XCTAssertEqual(ModelManagement.displayHost("https://api.example.com/v1"), "api.example.com")
        XCTAssertEqual(ModelManagement.displayHost("not a url"), "not a url")
    }

    func testBudgetHintSaysOnlyTheLimitsThereAre() {
        func hint(_ min: Int?, _ max: Int?) -> String {
            ModelManagement.budgetHint(ModelControl(key: "reasoningBudget", type: "integer", label: "Budget", min: min, max: max))
        }
        XCTAssertTrue(hint(100, 900).hasPrefix("Between 100 and 900 tokens."))
        XCTAssertTrue(hint(100, nil).hasPrefix("At least 100 tokens."))
        XCTAssertTrue(hint(0, 900).hasPrefix("Up to 900 tokens."))
        XCTAssertTrue(hint(nil, nil).hasPrefix("In tokens."))
    }

    func testServerHealth() {
        func health(_ status: String, url: String? = "http://127.0.0.1:8080/v1") -> BackendHealth? {
            BackendHealth.of(BackendStatus(type: "http", status: status, url: url))
        }
        XCTAssertEqual(health("ok"), .connected)
        XCTAssertEqual(health("reachable"), .noModelList)
        XCTAssertEqual(health("unreachable"), .unreachable)
        XCTAssertEqual(health("probing"), .checking)
        XCTAssertNil(health("something-new"), "a word this app does not know is not guessed at")
        XCTAssertNil(health("ok", url: nil), "a decision-only server has no model list to be reached for")
        XCTAssertEqual(health("unreachable", url: nil), .keyUnreadable)
    }

    func testWhatATestAndACheckSay() {
        XCTAssertNil(BackendPage.said(.probing))
        XCTAssertEqual(BackendPage.said(.ok(1)), .good("Connected: 1 model"))
        XCTAssertEqual(BackendPage.said(.ok(3)), .good("Connected: 3 models"))
        XCTAssertEqual(BackendPage.said(.reachable("HTTP 500")), .caution("No model list: HTTP 500"))
        XCTAssertEqual(BackendPage.said(.fail("refused")), .bad("refused"))
        XCTAssertNil(BackendPage.said(.verifying))
        XCTAssertEqual(BackendPage.said(.verdict(supported: true, detail: "")), .good("It works."))
        XCTAssertEqual(BackendPage.said(.verdict(supported: false, detail: "")), .bad("It cannot do this."))
        XCTAssertEqual(BackendPage.said(.error("offline")), .bad("The check failed: offline"))
    }

    func testForgettingABackendLeavesTheOthersAnswers() {
        var checks = BackendChecks(
            probes: ["lab": .ok(1), "lab-2": .ok(2)],
            verifies: ["lab/m/agent": .verifying, "lab-2/m/agent": .verifying]
        )
        checks.forget("lab")
        XCTAssertEqual(checks, BackendChecks(probes: ["lab-2": .ok(2)], verifies: ["lab-2/m/agent": .verifying]))
    }
}
#endif
