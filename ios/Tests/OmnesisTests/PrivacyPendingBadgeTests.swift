// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the privacy and watch ledgers add to the menu's Approvals waiting row. It
/// is the count of decisions that are genuinely still open, taken from the gateway's own ledger totals — a
/// badge built from a page would under-report the moment the backlog outgrew
/// one page, and the whole point of the badge is that it is not visited.
final class PrivacyPendingBadgeTests: PrivacyClientTestCase {
    private func page(_ totalCount: Int, rows: Int = 1) -> String {
        let approvals = (0 ..< rows).map { index in
            """
            {"id":"approval-\(index)","taskId":"task-\(index)","workflowId":"workflow-1",
             "conversationId":"conversation-1","workflowName":"Weekly digest",
             "externalAgent":{"displayName":"Studio agent","source":"token"},
             "status":"pending","createdAt":1786851000000,"expiresAt":1786854600000,
             "resolvedAt":null}
            """
        }
        let rowsJSON = approvals.joined(separator: ",")
        return "{\"approvals\":[\(rowsJSON)],\"nextCursor\":null,\"totalCount\":\(totalCount)}"
    }

    private func watchRequestPage(_ totalCount: Int) -> String {
        "{\"approvals\":[],\"nextCursor\":null,\"totalCount\":\(totalCount)}"
    }

    func testStandaloneTaskIsCountedAndOfferedOnce() async throws {
        let session = MockSession()
        session.responder = { [weak self] request in
            let body = switch request.url?.path {
            case "/admin/watch/pending-decisions": #"{"total":1,"taskConfirmations":1,"watchIds":["w1"]}"#
            case "/admin/watch/watches":
                #"{"watches":[{"id":"w1","name":"Budget","status":"active","firings":0,"awaitingTaskConfirmation":true}]}"#
            default: #"{"approvals":[],"totalCount":0}"#
            }
            return self!.response(request, body: body)
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)
        let watches = WatchesClient(baseURL: baseURL, token: "omn_test", session: session)
        let count = try await readPendingDecisions(client: client, watches: watches).total
        XCTAssertEqual(count, 1)
        var offers = PrivacyApprovalOffers()
        let offer = await offers.next(client: client, watches: watches)
        XCTAssertEqual(offer, .watchTask(watchId: "w1"))
        try offers.offered.insert(XCTUnwrap(offer).key)
        let again = await offers.next(client: client, watches: watches)
        XCTAssertNil(again)
        let listed = try await watches.listWatches()
        let sections = watchesListSections(watches: listed, pendingApprovals: [], requests: [])
        XCTAssertEqual(sections.needsApproval.first?.watch?.id, "w1")
        XCTAssertTrue(sections.watches.isEmpty)
    }

    func testAnOfferDoesNotWaitForLowerPriorityReads() async {
        let session = MockSession()
        session.responder = { [weak self] request in
            if request.url?.path == "/admin/privacy/approvals" {
                return self!.response(request, body: self!.page(1))
            }
            return self!.response(request, body: """
            {"approvals":[{"id":"request","subscriptionId":"subscription","workflowHandle":"workflow",
             "integration":{"displayName":"Studio agent","source":"token"},"status":"pending",
             "interpretedCondition":{"summary":"A document arrived","pushDetail":"existence"},
             "revisionId":"revision","revision":1,"createdAt":100,"expiresAt":200}],"nextCursor":null,"totalCount":1}
            """)
        }
        let privacy = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)
        let watches = WatchesClient(baseURL: baseURL, token: "omn_test", session: session)
        var offers = PrivacyApprovalOffers()
        let answer = await offers.next(client: privacy, watches: watches)
        XCTAssertEqual(answer, .answer(id: "approval-0"))
        XCTAssertEqual(session.requests.count, 1)

        offers.offered.insert("approval-0")
        let watch = await offers.next(client: privacy, watches: watches)
        XCTAssertEqual(watch, .watchRequest(id: "request"))
        XCTAssertEqual(session.requests.count, 3)
        XCTAssertEqual(session.requests.last?.url?.path, "/admin/privacy/subscription-approvals")
    }

    /// The ledger reports 7 open decisions while the requested page holds one
    /// row. The badge must read 7.
    func testCountsTheLedgerTotalNotThePageLength() async throws {
        let session = MockSession()
        session.responder = { [weak self] request in
            self!.response(request, body: self!.page(7))
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)

        let total = try await readPendingDecisions(
            client: client,
            watches: nil
        ).total

        XCTAssertEqual(total, 7)
        XCTAssertEqual(queryItems(session.requests[0]), ["status": "pending", "limit": "1"])
        XCTAssertEqual(session.requests[0].url?.path, "/admin/privacy/approvals")
        XCTAssertEqual(session.requests.count, 1, "watch requests were not asked for")
    }

    /// Where the watch surface exists, a request for a standing watch is the
    /// same kind of open decision and is counted alongside the held answers.
    func testAddsWatchRequestsWhereThatSurfaceExists() async throws {
        let session = MockSession()
        session.responder = { [weak self] request in
            let isWatchRequests = request.url?.path == "/admin/privacy/subscription-approvals"
            return self!.response(
                request,
                body: isWatchRequests ? self!.watchRequestPage(2) : self!.page(3)
            )
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)

        let total = try await readPendingDecisions(
            client: client,
            watches: WatchesClient(baseURL: baseURL, token: "omn_test", session: session)
        ).total

        XCTAssertEqual(total, 5)
        XCTAssertEqual(
            session.requests.map { $0.url?.path ?? "" },
            ["/admin/privacy/approvals", "/admin/privacy/subscription-approvals", "/admin/watch/pending-decisions"]
        )
    }

    /// An instruction change an agent asked for waits for the owner like a
    /// watch request, so it is counted too; a gateway without the count adds
    /// nothing.
    func testAddsInstructionChangesWhereTheGatewayCountsThem() async throws {
        let session = MockSession()
        var counts = true
        session.responder = { [weak self] request in
            switch request.url?.path {
            case "/admin/watch/pending-decisions":
                return counts
                    ? self!.response(
                        request,
                        body: #"{"total":3,"newWatches":2,"instructionChanges":1,"watchIds":["w-1","w-2","w-3"]}"#
                    )
                    : self!.response(request, status: 404, body: "{}")
            case "/admin/privacy/subscription-approvals":
                return self!.response(request, body: self!.watchRequestPage(2))
            default:
                return self!.response(request, body: self!.page(3))
            }
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)
        let watches = WatchesClient(baseURL: baseURL, token: "omn_test", session: session)

        let counted = try await readPendingDecisions(client: client, watches: watches).total
        counts = false
        let older = try await readPendingDecisions(client: client, watches: watches).total

        XCTAssertEqual(counted, 6)
        XCTAssertEqual(older, 5)
    }

    /// A gateway that does not serve the watch-request route must not take the
    /// held answers down with it — that half of the sum is best-effort.
    func testWatchRequestFailureLeavesTheHeldAnswersCounted() async throws {
        let session = MockSession()
        session.responder = { [weak self] request in
            let isWatchRequests = request.url?.path == "/admin/privacy/subscription-approvals"
            return self!.response(
                request,
                status: isWatchRequests ? 404 : 200,
                body: isWatchRequests ? "{}" : self!.page(3)
            )
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)

        let total = try await readPendingDecisions(
            client: client,
            watches: WatchesClient(baseURL: baseURL, token: "omn_test", session: session)
        ).total

        XCTAssertEqual(total, 3)
    }

    /// The ledger read itself failing is not a count of zero dressed up as
    /// one — it throws, and the caller decides (the badge clears).
    func testLedgerFailureThrows() async {
        let session = MockSession()
        session.responder = { [weak self] request in
            self!.response(request, status: 500, body: "boom")
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)

        do {
            _ = try await readPendingDecisions(
                client: client,
                watches: WatchesClient(baseURL: baseURL, token: "omn_test", session: session)
            )
            XCTFail("expected the ledger failure to propagate")
        } catch {
            // Expected.
        }
    }

    /// The page decodes what the badge and the auto-open both read off it: the
    /// exact total, and the oldest row's id.
    func testApprovalPageDecodesRowsAndTotal() async throws {
        let session = MockSession()
        session.responder = { [weak self] request in
            self!.response(request, body: self!.page(4, rows: 2))
        }
        let client = PrivacyClient(baseURL: baseURL, token: "omn_test", session: session)

        let page = try await client.listApprovals(status: "pending", limit: 2, cursor: "cursor 1")

        XCTAssertEqual(page.totalCount, 4)
        XCTAssertNil(page.nextCursor)
        XCTAssertEqual(page.approvals.map(\.id), ["approval-0", "approval-1"])
        XCTAssertEqual(page.approvals.first?.status, .pending)
        XCTAssertEqual(page.approvals.first?.externalAgent?.displayName, "Studio agent")
        XCTAssertEqual(
            queryItems(session.requests[0]),
            ["status": "pending", "limit": "2", "cursor": "cursor 1"]
        ).total
    }
}
