// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the menu's Approvals waiting row counts, and what it opens.
final class WaitingApprovalsTests: PrivacyClientTestCase {
    func testNothingWaitingHasNoKinds() {
        let waiting = WaitingApprovals(devices: 0, access: 0, decisions: PendingDecisions())
        XCTAssertTrue(waiting.entries.isEmpty)
        XCTAssertEqual(waiting.total, 0)
        XCTAssertNil(waiting.onlyKind)
    }

    func testEveryKindIsCountedTheOnesThatExpireSoonestFirst() {
        let waiting = WaitingApprovals(
            devices: 1,
            access: 2,
            decisions: PendingDecisions(heldAnswers: 3, watchRequests: 4, instructionChanges: 5, taskConfirmations: 6)
        )
        XCTAssertEqual(waiting.entries.map(\.kind), [.devices, .access, .answers, .watches, .changes, .tasks])
        XCTAssertEqual(waiting.entries.map(\.count), [1, 2, 3, 4, 5, 6])
        XCTAssertEqual(waiting.total, 21)
        XCTAssertNil(waiting.onlyKind)
    }

    func testOneKindWaitingOpensItselfHoweverManyItHolds() {
        XCTAssertEqual(WaitingApprovals(devices: 0, access: 3, decisions: PendingDecisions()).onlyKind, .access)
        XCTAssertEqual(
            WaitingApprovals(devices: 0, access: 0, decisions: PendingDecisions(taskConfirmations: 1)).onlyKind,
            .tasks
        )
    }

    /// Each decision of a watch is its own kind. A gateway without the breakdown counts only requests for new watches.
    func testWatchDecisionsAreToldApartWhereTheGatewayDoes() async throws {
        let session = MockSession()
        var tellsApart = true
        session.responder = { [weak self] request in
            switch request.url?.path {
            case "/admin/watch/pending-decisions" where tellsApart:
                self!.response(request, body: #"{"total":4,"newWatches":1,"instructionChanges":2,"taskConfirmations":1}"#)
            case "/admin/watch/pending-decisions":
                self!.response(request, status: 404, body: "{}")
            case "/admin/privacy/subscription-approvals":
                self!.response(request, body: #"{"approvals":[],"nextCursor":null,"totalCount":1}"#)
            default:
                self!.response(request, body: #"{"approvals":[],"nextCursor":null,"totalCount":0}"#)
            }
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)
        let watches = WatchesClient(baseURL: baseURL, token: "omn_test", session: session)

        let counted = try await readPendingDecisions(client: client, watches: watches)
        tellsApart = false
        let older = try await readPendingDecisions(client: client, watches: watches)

        XCTAssertEqual(counted, PendingDecisions(watchRequests: 1, instructionChanges: 2, taskConfirmations: 1))
        XCTAssertEqual(older, PendingDecisions(watchRequests: 1))
    }

    /// What could not be read is said, and what could be read still counts.
    func testWatchDecisionsThatCannotBeReadMarkTheCountsAsIncomplete() async throws {
        for broken in ["/admin/watch/pending-decisions", "/admin/privacy/subscription-approvals"] {
            let session = MockSession()
            session.responder = { [weak self] request in
                switch request.url?.path {
                case broken: self!.response(request, status: 500, body: "{}")
                case "/admin/watch/pending-decisions": self!.response(request, body: #"{"total":0}"#)
                default: self!.response(request, body: #"{"approvals":[],"nextCursor":null,"totalCount":1}"#)
                }
            }
            let decisions = try await readPendingDecisions(
                client: PrivacyClient(baseURL: baseURL, token: "omn_test", session: session),
                watches: WatchesClient(baseURL: baseURL, token: "omn_test", session: session)
            )
            XCTAssertTrue(decisions.failed, broken)
            XCTAssertEqual(decisions.heldAnswers, 1, broken)
            XCTAssertTrue(WaitingApprovals(devices: 0, access: 0, decisions: decisions).failed, broken)
        }
    }
}
