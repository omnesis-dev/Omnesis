// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Where a claimed watch notification opens.
final class NotificationClaimerWatchRouteTests: XCTestCase {
    private func userInfo(route: String) throws -> [String: String]? {
        let json = """
        {"id":"00000000-0000-4000-8000-000000000001","kind":"watch","targetId":"fallback",
        "title":"Fictional","body":"Invented body","collapseId":"fictional","remaining":1,
        "route":\(route)}
        """
        let claimed = try JSONDecoder().decode(ClaimedNotification.self, from: Data(json.utf8))
        return claimed.userInfo["omnesis"] as? [String: String]
    }

    /// An empty firing key names no firing, so the banner opens the watch
    /// itself rather than a ledger line that cannot exist.
    func testAnEmptyFiringKeyOpensTheWatch() throws {
        XCTAssertEqual(
            try userInfo(route: #"{"kind":"watch","watchId":"watch-fictional","firingKey":""}"#),
            ["kind": "watch", "targetId": "watch-fictional"]
        )
    }

    func testAFiringKeyOpensItsLedgerLine() throws {
        XCTAssertEqual(
            try userInfo(route: #"{"kind":"watch","watchId":"watch-fictional","firingKey":"watch-fictional:3"}"#),
            ["kind": "watch-firing", "watchId": "watch-fictional", "firingKey": "watch-fictional:3"]
        )
    }

    // MARK: - The item a firing was reached through

    private let itemRoute = #"{"kind":"watch","watchId":"watch-fictional","firingKey":"watch-fictional:3","#

    func testAFiringThatNamesAnItemOpensTheDocumentAtThatItem() throws {
        let payload = try XCTUnwrap(try userInfo(route: itemRoute + #""docId":"doc-day","itemId":"chat:msg-4"}"#))
        XCTAssertEqual(payload, [
            "kind": "watch-firing", "watchId": "watch-fictional", "firingKey": "watch-fictional:3",
            "docId": "doc-day", "itemId": "chat:msg-4",
        ])
        XCTAssertEqual(
            PushTarget.fromUserInfo(["omnesis": payload]),
            .watchFiringItem(
                watchId: "watch-fictional",
                firingKey: "watch-fictional:3",
                item: DocumentRoute(documentId: "doc-day", itemId: "chat:msg-4")
            )
        )
    }

    func testAnItemIdMayHoldAnyScript() throws {
        let payload = try XCTUnwrap(try userInfo(route: itemRoute + #""docId":"doc-day","itemId":"メッセージ 🔑/4"}"#))
        XCTAssertEqual(
            PushTarget.fromUserInfo(["omnesis": payload]),
            .watchFiringItem(
                watchId: "watch-fictional",
                firingKey: "watch-fictional:3",
                item: DocumentRoute(documentId: "doc-day", itemId: "メッセージ 🔑/4")
            )
        )
    }

    /// A gateway that names no item, or half of one, sends what it always
    /// sent, and the tap lands on the firing's line of the ledger.
    func testAFiringWithoutAWholeItemReferenceOpensItsLedgerLine() throws {
        let ledgerLine = ["kind": "watch-firing", "watchId": "watch-fictional", "firingKey": "watch-fictional:3"]
        let long = String(repeating: "x", count: 1025)
        for fields in [
            #""docId":"doc-day"}"#,
            #""itemId":"msg-4"}"#,
            #""docId":"","itemId":"msg-4"}"#,
            #""docId":"doc-day","itemId":""}"#,
            #""docId":7,"itemId":"msg-4"}"#,
            #""docId":"doc-day","itemId":null}"#,
            #""docId":"doc-day","itemId":"\#(long)"}"#,
            #""docId":"\#(long)","itemId":"msg-4"}"#,
        ] {
            let payload = try userInfo(route: itemRoute + fields)
            XCTAssertEqual(payload, ledgerLine, fields)
            XCTAssertEqual(
                PushTarget.fromUserInfo(["omnesis": payload ?? [:]]),
                .watchFiring(watchId: "watch-fictional", firingKey: "watch-fictional:3"),
                fields
            )
        }
    }

    func testAConversationStillWinsOverAnItem() throws {
        XCTAssertEqual(
            try userInfo(route: itemRoute + #""conversationId":"conv-1","docId":"doc-day","itemId":"msg-4"}"#),
            ["kind": "agent-answer", "targetId": "conv-1"]
        )
    }

    func testAnItemWithoutAFiringOpensTheWatch() throws {
        XCTAssertEqual(
            try userInfo(route: #"{"kind":"watch","watchId":"watch-fictional","docId":"doc-day","itemId":"msg-4"}"#),
            ["kind": "watch", "targetId": "watch-fictional"]
        )
    }

    func testATapPayloadThatNamesHalfAnItemOpensTheLedgerLine() {
        let base: [String: Any] = ["kind": "watch-firing", "watchId": "w-listing", "firingKey": "w-listing:7"]
        let halves: [[String: Any]] = [
            ["docId": "doc-day"], ["itemId": "msg-4"], ["docId": "doc-day", "itemId": 4], ["docId": "", "itemId": "msg-4"],
        ]
        for extra in halves {
            XCTAssertEqual(
                PushTarget.fromUserInfo(["omnesis": base.merging(extra) { $1 }]),
                .watchFiring(watchId: "w-listing", firingKey: "w-listing:7")
            )
        }
    }

    func testAnItemTargetOpensInWatchesAndLogsNoIds() {
        let target = PushTarget.watchFiringItem(
            watchId: "w-listing",
            firingKey: "w-listing:7",
            item: DocumentRoute(documentId: "doc-day", itemId: "msg-4")
        )
        XCTAssertEqual(target.kindName, "watch-firing")
        XCTAssertEqual(homeTab(for: target), .watches)
    }
}

/// The shared claim envelope preserves each typed destination before local navigation.
extension NotificationClaimerTests {
    func testTypedRoutesPreserveAllSixLocalDestinations() throws {
        let cases: [ClaimRouteCase] = [
            ClaimRouteCase(
                "agent-answer",
                #"{"kind":"agent-answer","conversationId":"conv-answer"}"#,
                .agentAnswer(conversationId: "conv-answer"),
                ["kind": "agent-answer", "targetId": "conv-answer"]
            ),
            ClaimRouteCase(
                "conversation",
                #"{"kind":"conversation","conversationId":"conv-update"}"#,
                .conversation(conversationId: "conv-update"),
                ["kind": "conversation", "targetId": "conv-update"]
            ),
            ClaimRouteCase(
                "watch",
                #"{"kind":"watch","watchId":"watch-fictional","firingKey":"watch-fictional:17"}"#,
                .watch(
                    watchId: "watch-fictional",
                    firingKey: "watch-fictional:17",
                    conversationId: nil
                ),
                ["kind": "watch-firing", "watchId": "watch-fictional", "firingKey": "watch-fictional:17"]
            ),
            ClaimRouteCase(
                "watch",
                #"{"kind":"watch","watchId":"watch-fictional"}"#,
                .watch(watchId: "watch-fictional", firingKey: nil, conversationId: nil),
                ["kind": "watch", "targetId": "watch-fictional"]
            ),
            ClaimRouteCase(
                "needs-auth",
                #"{"kind":"needs-auth","sourceId":"fictional:account"}"#,
                .needsAuth(sourceId: "fictional:account", providerId: nil),
                ["kind": "needs-auth", "targetId": "fictional:account"]
            ),
            ClaimRouteCase(
                "privacy-approval",
                #"{"kind":"privacy-approval","approvalId":"approval-fictional"}"#,
                .privacyApproval(approvalId: "approval-fictional"),
                ["kind": "privacy-approval", "targetId": "approval-fictional"]
            ),
            ClaimRouteCase(
                "privacy-approval",
                #"{"kind":"privacy-approval","approvalId":"approval-watch","approvalKind":"watch"}"#,
                .privacyApproval(approvalId: "approval-watch", approvalKind: .watch),
                ["kind": "privacy-approval", "targetId": "approval-watch", "approvalKind": "watch"]
            ),
            ClaimRouteCase(
                "access-authorization",
                #"{"kind":"access-authorization"}"#,
                .accessAuthorization,
                ["kind": "access-authorization", "targetId": "access"]
            ),
        ]

        for entry in cases {
            let kind = entry.kind
            let routeJSON = entry.json
            let expectedRoute = entry.route
            let expectedUserInfo = entry.userInfo
            let json = """
            {"id":"00000000-0000-4000-8000-000000000001","kind":"\(
                kind
            )","targetId":"fallback","title":"Fictional","body":"Invented body","collapseId":"fictional","remaining":1,"route":\(routeJSON)}
            """
            let claimed = try JSONDecoder().decode(ClaimedNotification.self, from: Data(json.utf8))
            XCTAssertEqual(claimed.route, expectedRoute)
            XCTAssertEqual(claimed.userInfo["omnesis"] as? [String: String], expectedUserInfo)
        }
    }

    func testUnknownWatchApprovalKindsCannotFallBackToAnswerReview() {
        for value in ["\"future\"", "null", "{}", "1"] {
            let json = """
            {"kind":"privacy-approval","approvalId":"approval-example","approvalKind":\(value)}
            """
            XCTAssertThrowsError(try JSONDecoder().decode(ClaimedNotificationRoute.self, from: Data(json.utf8)))
        }
    }

    func testMismatchedTypedRouteCannotOverrideTheFlatFallback() throws {
        let json = """
        {"id":"00000000-0000-4000-8000-000000000001","kind":"agent-answer",
        "targetId":"conversation-fallback","title":"Fictional","body":"Invented body","collapseId":"fictional","remaining":1,
        "route":{"kind":"conversation","conversationId":"conversation-wrong"}}
        """
        let claimed = try JSONDecoder().decode(ClaimedNotification.self, from: Data(json.utf8))

        XCTAssertEqual(
            claimed.userInfo["omnesis"] as? [String: String],
            ["kind": "agent-answer", "targetId": "conversation-fallback"]
        )
    }

    func testFutureTypedRouteUsesTheFlatFallback() throws {
        let json = """
        {"id":"00000000-0000-4000-8000-000000000001","kind":"watch",
        "targetId":"watch-fallback","title":"Fictional","body":"Invented body","collapseId":"fictional","remaining":1,
        "route":{"kind":"future-kind","futureId":"future"}}
        """
        let claimed = try JSONDecoder().decode(ClaimedNotification.self, from: Data(json.utf8))

        XCTAssertEqual(claimed.route, .unknown)
        XCTAssertEqual(
            claimed.userInfo["omnesis"] as? [String: String],
            ["kind": "watch", "targetId": "watch-fallback"]
        )
    }
}

private struct ClaimRouteCase {
    let kind: String
    let json: String
    let route: ClaimedNotificationRoute
    let userInfo: [String: String]

    init(_ kind: String, _ json: String, _ route: ClaimedNotificationRoute, _ userInfo: [String: String]) {
        self.kind = kind
        self.json = json
        self.route = route
        self.userInfo = userInfo
    }
}
