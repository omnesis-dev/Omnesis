// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The ways a sign-in can come back, from the wire to the rows of the list.
final class SignInOptionsTests: XCTestCase {
    private func challenge(_ ways: String) throws -> SignInChallenge {
        let text = #"{"kind":"redirect","title":"Sign in","url":"https://accounts.example.com/o","via":"page","ways":\#(ways)}"#
        return try JSONDecoder().decode(SignInChallenge.self, from: Data(text.utf8))
    }

    private let listed = [
        ReturnWay(via: .loopback, address: "http://localhost:3999/cb", skip: ["g", "p"], isCurrent: true),
        ReturnWay(via: .gateway, address: "https://gateway.example.com/oauth/callback", skip: ["l", "p"]),
        ReturnWay(via: .page, address: "https://signin.example.com/return", skip: ["l", "g"], isPassedOver: true),
    ]

    private func page(ways: [ReturnWay], otherWay: [String]? = nil, paste: Bool = true) -> SignInStep.Page {
        SignInStep.Page(
            url: "https://accounts.example.com/o",
            acceptsPaste: paste,
            finishesOnCollector: true,
            otherWay: otherWay,
            ways: ways
        )
    }

    private func options(_ page: SignInStep.Page, waitsOnComputer: Bool = false) -> [SignInOption] {
        page.options(waitsOnComputer: waitsOnComputer, phone: "This iPhone", machine: "Studio")
    }

    func testReadsTheWaysOfTheSharedFixture() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("wire-fixtures/auth-challenge-redirect-page.json")
        let pending = try JSONDecoder().decode(SignInRecord.Pending.self, from: Data(contentsOf: url))
        XCTAssertEqual(pending.challenge.ways.map(\.via), [.gateway, .page, .loopback])
        XCTAssertEqual(pending.challenge.ways.map(\.isCurrent), [false, true, false])
        XCTAssertEqual(pending.challenge.ways.map(\.isPassedOver), [true, false, false])
        XCTAssertEqual(pending.challenge.ways.last?.address, "http://localhost:3000/oauth2callback")
        XCTAssertEqual(pending.challenge.ways.last?.skip.count, 2)
    }

    func testAnEntryThatCannotBeReadIsLeftOut() throws {
        let ways = try challenge(#"""
        [{"via":"pigeon","address":"https://a.example.com","skip":[]},
         {"via":"page","skip":[]},
         {"via":"page","address":"https://b.example.com"},
         {"via":"page","address":"https://c.example.com","skip":null},
         7, null,
         {"via":"gateway","address":"https://d.example.com","skip":["x"],"current":"yes","passedOver":null,"colour":"blue"}]
        """#).ways
        XCTAssertEqual(ways, [ReturnWay(via: .gateway, address: "https://d.example.com", skip: ["x"])])
        for nothing in ["null", "[]", "{}", #""page""#] {
            XCTAssertEqual(try challenge(nothing).ways, [], nothing)
        }
    }

    func testEveryWayHasARowAndPastingComesLast() {
        let rows = options(page(ways: listed, otherWay: ["l"]))
        XCTAssertEqual(rows.map(\.title), ["This iPhone", "Your gateway", "Omnesis sign-in page", "Paste it yourself"])
        XCTAssertEqual(rows.prefix(3).map(\.detail), listed.map(\.address))
        XCTAssertEqual(rows.map(\.action), [.stay, .startOver(without: ["l", "p"]), .startOver(without: ["l", "g"]), .paste])
        XCTAssertEqual(rows.map(\.isPassedOver), [false, false, true, false])
        XCTAssertEqual(options(page(ways: listed, paste: false)).count, 3)
    }

    func testTheComputerIsNamedWhereThisPhoneCannotCatchTheAddress() {
        let page = page(ways: listed)
        XCTAssertTrue(page.waitsOnComputer(comesBack: true))
        let rows = options(page, waitsOnComputer: true)
        XCTAssertEqual(rows.map(\.title), ["Studio", "Your gateway", "Omnesis sign-in page", "Paste it yourself"])
        XCTAssertEqual(rows.first?.action, .useComputer)
    }

    func testAnOlderComputerOffersItsNextWayAndPasting() {
        let rows = options(page(ways: [], otherWay: ["l"]))
        XCTAssertEqual(rows.map(\.title), ["Try another way", "Paste it yourself"])
        XCTAssertEqual(rows.first?.action, .startOver(without: ["l"]))
        XCTAssertEqual(options(page(ways: [])).map(\.action), [.paste])
        XCTAssertEqual(options(page(ways: []), waitsOnComputer: true).map(\.action), [.useComputer, .paste])
    }
}
