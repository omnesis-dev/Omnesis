// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
import XCTest

/// How a possible duplicate reads and whether its people start ticked.
final class MergeStanceTests: XCTestCase {
    private struct Sample: Decodable {
        let name: String
        let startsTicked: Bool
        let stances: [String?]
        let items: [MergeCandidate]
    }

    /// The cases every client agrees on: `wire-fixtures/merge-suggestions.json`, in the copy beside this test.
    func testEverySharedCaseReadsAndStartsAsOnEveryClient() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .appendingPathComponent("wire-fixtures/merge-suggestions.json")
        let samples = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        XCTAssertFalse(samples.isEmpty)
        for sample in samples {
            let stances = sample.items.map(\.stance)
            XCTAssertEqual(stances.map { $0?.rawValue }, sample.stances, sample.name)
            XCTAssertEqual(MergeStance.startsTicked(stances), sample.startsTicked, sample.name)
        }
    }

    func testAChoiceOutlivesAnotherStartAndEndsWithItsGroup() {
        let people = ["p1", "p2", "p3"]
        var ticks = MergeTicks()
        XCTAssertEqual(ticks.ticked(people, in: "g", startsTicked: true), people)
        XCTAssertEqual(ticks.ticked(people, in: "g", startsTicked: false), [])
        ticks.set(["p1"], in: "g", ticked: true)
        ticks.set(["p2"], in: "g", ticked: false)
        XCTAssertEqual(ticks.ticked(people, in: "g", startsTicked: true), ["p1", "p3"])
        XCTAssertEqual(ticks.ticked(people, in: "g", startsTicked: false), ["p1"])
        XCTAssertEqual(ticks.ticked(people, in: "other", startsTicked: false), [])
        ticks.forget("g")
        XCTAssertEqual(ticks.ticked(people, in: "g", startsTicked: false), [])
    }
}
