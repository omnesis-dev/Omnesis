// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
@testable import Omnesis
import XCTest

@available(iOS 17.0, *)
final class ModelStartingTests: XCTestCase {
    private let ocr = CapabilityMeta(role: "ocr", title: "OCR", description: "", icon: "ocr")
    private let start = Date(timeIntervalSince1970: 1_800_000_000)
    private let loading = ResolvedAssignment(kind: "http", available: false, reason: "The model server does not answer.")

    private func overview(_ assignment: ResolvedAssignment?) -> ModelsOverview {
        ModelsOverview(
            assignmentDisplays: [:],
            capabilities: [ocr],
            inference: InferenceOverview(backends: [:], assignments: assignment.map { ["ocr": $0] } ?? [:]),
            catalog: [],
            installed: []
        )
    }

    func testAModelJustChosenIsStartingForItsFirstMinute() {
        var starting = ModelStarting()
        XCTAssertEqual(starting.roles(in: overview(loading), now: start), [], "nothing was chosen here")
        starting.chosen("ocr", now: start)
        XCTAssertEqual(starting.roles(in: overview(loading), now: start), ["ocr"])
        XCTAssertEqual(starting.roles(in: overview(loading), now: start.addingTimeInterval(59)), ["ocr"])
        XCTAssertEqual(starting.roles(in: overview(loading), now: start.addingTimeInterval(60)), [])
    }

    func testItIsNoLongerStartingOnceItAnswersOrIsTakenAway() {
        var starting = ModelStarting()
        starting.chosen("ocr", now: start)
        XCTAssertEqual(starting.roles(in: overview(ResolvedAssignment(kind: "http", available: true)), now: start), [])
        XCTAssertEqual(starting.roles(in: overview(nil), now: start), [])
        let broken = ResolvedAssignment(kind: "unresolved", reason: "Its service was removed.")
        XCTAssertEqual(starting.roles(in: overview(broken), now: start), [], "a broken choice is not loading")
        starting.cleared("ocr")
        XCTAssertEqual(starting.roles(in: overview(loading), now: start), [])
    }

    func testTheRowSaysStartingAndKeepsItsReasonForLater() {
        let starting = ModelManagement.capabilityStatus(ocr, overview: overview(loading), starting: true)
        XCTAssertEqual(starting.word, "Starting")
        XCTAssertNil(starting.reason)
        let waited = ModelManagement.capabilityStatus(ocr, overview: overview(loading))
        XCTAssertEqual(waited.word, "Needs attention")
        XCTAssertEqual(waited.reason, "The model server does not answer.")
        XCTAssertEqual(ModelManagement.availabilityWord(unavailable: true, starting: true), "Starting")
        XCTAssertEqual(ModelManagement.availabilityWord(unavailable: true, starting: false), "Unavailable")
        XCTAssertEqual(ModelManagement.availabilityWord(unavailable: false, starting: true), "Available")
    }
}
#endif
