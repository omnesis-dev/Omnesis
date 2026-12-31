// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopConnectionChoiceTests: XCTestCase {
    private typealias Access = DesktopGalleryAccess

    private func decode<T: Decodable>(_ type: T.Type, _ reply: PortalFixture.Reply) throws -> T {
        guard case .json(let json) = reply else { throw URLError(.cannotDecodeContentData) }
        return try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func overview(assistants: [String]? = nil) throws -> AccessOverview {
        try decode(AccessOverview.self, Access.overview(assistants: assistants ?? [Access.assistant()]))
    }

    private func choice(
        _ recommended: String,
        requiresAnswer: Bool = false,
        in overview: AccessOverview
    ) throws
        -> DesktopConnectionChoice {
        let found = try decode(
            AccessAuthorizationLookupEnvelope.self, Access.authorization(proposal: Access.proposal(recommended))
        )
        return try DesktopConnectionChoice(XCTUnwrap(found.connection), requiresAnswer: requiresAnswer, overview: overview)
    }

    func testItStartsFromWhatTheLibrarySuggests() throws {
        let known = try overview()
        XCTAssertEqual(try choice("replace", in: known).access, .replace)
        XCTAssertEqual(try choice("existing-level", in: known).access, .level("everyday"))
        XCTAssertEqual(try choice("new-level", in: known).access, .new)
        XCTAssertEqual(try choice("something-later", in: known).access, .new, "A suggestion this app does not know assumes nothing")
        let none = try overview(assistants: [])
        XCTAssertEqual(try choice("replace", in: none).access, .new, "The connection is gone")
    }

    func testEachChoiceNamesTheRevisionThatWasShown() throws {
        let known = try overview()
        let rules: () throws -> [AccessGrantRule] = { [.notes] }
        XCTAssertEqual(
            try choice("replace", in: known).selection(in: known, newRules: rules),
            .replaceConnection(connectionId: "c1", expectedGrantRevision: 1)
        )
        XCTAssertEqual(
            try choice("existing-level", in: known).selection(in: known, newRules: rules),
            .newConnection(name: "Claude Code", level: .existing(levelId: "everyday", expectedLevelRevision: 1))
        )
        XCTAssertEqual(
            try choice("new-level", in: known).selection(in: known, newRules: rules),
            .newConnection(name: "Claude Code", level: .new(name: "Claude Code", rules: [.notes]))
        )
    }

    func testWhatStandsInTheWay() throws {
        let known = try overview()
        func problem(_ choice: DesktopConnectionChoice) -> String? {
            choice.problem(requiresAnswer: false, overview: known)
        }
        var choice = try choice("replace", in: known)
        XCTAssertNil(problem(choice))
        choice.replaced = nil
        XCTAssertEqual(problem(choice), "Choose the connection it takes over.")
        choice.access = .level("gone")
        XCTAssertEqual(problem(choice), "Choose an access level.")
        choice.access = .level("family")
        XCTAssertNil(problem(choice))
        choice.name = "  "
        XCTAssertEqual(problem(choice), "Enter a name for this connection.")
        choice.name = "Claude Code"
        choice.access = .new
        choice.levelName = "family"
        XCTAssertNotNil(problem(choice), "Another level has this name")
    }

    func testAnAssistantThatAsksNeedsALevelThatAnswers() {
        let reading: [AccessGrantRule] = [.direct(sources: .init(mode: .all, sourceIds: []), scopePolicies: [])]
        XCTAssertFalse(DesktopConnectionChoice.fits(reading, requiresAnswer: true))
        XCTAssertTrue(DesktopConnectionChoice.fits(reading, requiresAnswer: false))
    }

    func testOnlyAChangedChoiceIsReadAgain() {
        let stale = GatewayClient.Error.serverError(status: 409, body: #"{"error":"stale-level-revision"}"#)
        let taken = GatewayClient.Error.serverError(status: 409, body: #"{"error":"level-name-taken"}"#)
        XCTAssertTrue(DesktopConnectionChoice.isStale(stale))
        XCTAssertFalse(DesktopConnectionChoice.isStale(taken))
        XCTAssertEqual(DesktopConnectionChoice.refusal(taken), "An access level already uses this name. Choose another.")
        XCTAssertNil(DesktopConnectionChoice.refusal(URLError(.timedOut)))
    }

    func testAKnownLevelIsAllowedWithoutChoosingSources() async throws {
        let asked = Access.authorization(proposal: Access.proposal("existing-level"))
        let fixture = try PortalFixture { request in request.httpMethod == "GET" ? asked : .json("{}") }
        defer { fixture.cleanup() }
        let context = DesktopAPIContext(api: fixture.api, id: 1), known = try overview()
        let model = DesktopAgentAuthorization()
        await model.requestLookup(id: "approval-1", context: context, overview: known)?.value
        XCTAssertFalse(model.choosesPermissions)
        XCTAssertTrue(model.canAllow(in: known))
        try await model.decide(approve: true, requestID: XCTUnwrap(model.requestID), context: context, overview: known)
        XCTAssertEqual(model.decision, .approved)
        let body = try XCTUnwrap(fixture.requests.last?.httpBody)
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let level = try XCTUnwrap((sent["selection"] as? [String: Any])?["level"] as? [String: Any])
        XCTAssertEqual(level["levelId"] as? String, "everyday")
        XCTAssertEqual(level["expectedLevelRevision"] as? Int, 1)
    }

    func testAChoiceThatCannotBeMadeIsSkippedByTheArrowKeys() {
        let choices = [
            DesktopRadioChoice(value: 1, title: "One"), DesktopRadioChoice(value: 2, title: "Two", available: false),
            DesktopRadioChoice(value: 3, title: "Three"),
        ]
        let values = choices.filter(\.available).map(\.value)
        XCTAssertEqual(DesktopRadioGroup.moved(1, .down, among: values), 3)
    }
}
