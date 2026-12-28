// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import OmnesisDesktop
import XCTest

/// What the sign-in step reads and says about the ways to come back, and what a finished setup says.
@MainActor
final class DesktopSourceReturnWaysTests: XCTestCase {
    func testWaysThisVersionCannotReadAreLeftOut() throws {
        let ways = try ways(#"""
        [{"via":"gateway","address":"https://library.example.com/cb","skip":["a"],"passedOver":true,"later":{"x":1}},
         {"via":"pigeon","address":"https://pigeon.example.com","skip":[]},
         {"via":"page","skip":[]}, {"via":"page","address":"https://signin.example.com/return"},
         "gateway", null, 3,
         {"via":"loopback","address":"http://localhost:3000/cb","skip":["b","c"],"current":true}]
        """#)
        XCTAssertEqual(ways.map(\.via), [.gateway, .loopback])
        XCTAssertEqual(ways.map(\.skip), [["a"], ["b", "c"]])
        XCTAssertEqual(ways.map(\.isCurrent), [false, true])
        XCTAssertEqual(ways.map(\.isPassedOver), [true, false])
    }

    func testAnythingButAListIsNoList() throws {
        for value in ["null", "3", #""all""#, "{}", "[]"] {
            XCTAssertEqual(try ways(value), [], value)
        }
        XCTAssertNil(try challenge("").ways)
    }

    func testEachWayIsARowWithItsNameAddressAndMark() throws {
        let ways = try ways(#"""
        [{"via":"gateway","address":"https://library.example.com/cb","skip":["a"],"passedOver":true},
         {"via":"page","address":"https://signin.example.com/return","skip":["b"],"current":true},
         {"via":"loopback","address":"http://localhost:3000/cb","skip":["c"]}]
        """#)
        let options = SourceReturnOption.list(ways: ways, otherWay: ["next"], localhost: "Studio", acceptsPaste: true)
        XCTAssertEqual(options.map(\.title), ["Your gateway", "Omnesis sign-in page", "Studio", "Paste it yourself"])
        XCTAssertEqual(options.map(\.mark), ["Skipped last time", "Using this one", nil, nil])
        XCTAssertEqual(options.map(\.action), [.startOver(without: ["a"]), .stay, .startOver(without: ["c"]), .paste])
        XCTAssertEqual(options.prefix(3).map(\.detail), ways.map(\.address))
    }

    func testALibraryThatNamesOnlyTheNextWayGetsOneRowForIt() {
        let options = SourceReturnOption.list(ways: [], otherWay: ["next"], localhost: "This Mac", acceptsPaste: true)
        XCTAssertEqual(options.map(\.title), ["Try another way", "Paste it yourself"])
        XCTAssertEqual(options.first?.action, .startOver(without: ["next"]))
        XCTAssertEqual(SourceReturnOption.list(ways: [], otherWay: nil, localhost: "", acceptsPaste: false), [])
    }

    func testAFinishedSetupNamesTheAccounts() {
        func outcome(_ added: Int, _ names: [String], _ renewed: Int, _ again: [String]) -> [String?] {
            let outcome = SourceSetupOutcome(added: added, named: names, renewed: renewed, named: again, source: "Mail")
            return [outcome.title, outcome.message]
        }
        let account = "maya@example.com"
        XCTAssertEqual(outcome(1, [account], 0, []), ["Connected as \(account)", "Omnesis is reading it now."])
        XCTAssertEqual(outcome(1, [], 0, []), ["Omnesis is reading it now", nil])
        XCTAssertEqual(outcome(0, [], 1, [account]), ["\(account) was already connected", "Its sign-in was renewed."])
        XCTAssertEqual(outcome(0, [], 1, []), ["Mail was already connected", "Its sign-in was renewed."])
        XCTAssertEqual(outcome(0, [], 0, []).first, "Collecting now")
        XCTAssertEqual(
            outcome(1, [account], 1, ["team@example.com"]).last,
            "Omnesis is reading it now. team@example.com was already connected. Its sign-in was renewed."
        )
    }

    private func challenge(_ more: String) throws -> AuthSnapshot.Challenge {
        try JSONDecoder().decode(AuthSnapshot.Challenge.self, from: Data(#"{"kind":"redirect","title":"Sign in"\#(more)}"#.utf8))
    }

    private func ways(_ value: String) throws -> [SourceReturnWay] {
        try challenge(#","ways":\#(value)"#).ways?.list ?? []
    }
}
