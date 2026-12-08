// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopAuditRefreshTests: XCTestCase {
    private func exchange(_ id: String, at createdAt: Int64) -> PrivacyExchangePresentation {
        PrivacyExchangePresentation(
            taskId: id, conversationId: "c", workflowId: "w",
            externalAgent: PrivacyExternalAgent(displayName: "Invented assistant", integrationSlug: "invented", source: .principal),
            workflow: PrivacyExchangeWorkflow(name: "Answer", purpose: "Answer"),
            question: "An invented question \(id)", status: .released, outcome: .shared, createdAt: createdAt, resolvedAt: nil,
            sharedAt: nil, sharedAnswer: nil, pendingCandidate: nil, reductions: [], approval: nil, userDecision: nil, review: nil
        )
    }

    /// Exchanges `from` down to `to`, newest first, one millisecond apart.
    private func exchanges(_ from: Int, through to: Int) -> [PrivacyExchangePresentation] {
        stride(from: from, through: to, by: -1).map { exchange("e\($0)", at: Int64($0)) }
    }

    func testRefreshKeepsLoadedOlderPagesWhenTheNewestPageReachesThem() {
        // Shown: e100…e1 after loading two older pages; nothing older remains past cursor "c3".
        let shown = exchanges(100, through: 1)
        let newest = PrivacyExchangeFeedPage(exchanges: exchanges(105, through: 56), nextCursor: "c55")
        let refreshed = DesktopAuditModel.refreshed(shown: shown, nextCursor: "c3", newest: newest)
        XCTAssertEqual(refreshed.exchanges.map(\.id), exchanges(105, through: 1).map(\.id))
        XCTAssertEqual(refreshed.nextCursor, "c3")
    }

    func testRefreshDropsOlderPagesWhenNewExchangesLeaveAGap() {
        // More than one page arrived since: e151…e101 were never loaded, so keeping e100…e1 would hide them.
        let shown = exchanges(100, through: 1)
        let newest = PrivacyExchangeFeedPage(exchanges: exchanges(200, through: 151), nextCursor: "c150")
        let refreshed = DesktopAuditModel.refreshed(shown: shown, nextCursor: "c0", newest: newest)
        XCTAssertEqual(refreshed.exchanges.map(\.id), exchanges(200, through: 151).map(\.id))
        XCTAssertEqual(refreshed.nextCursor, "c150", "Paging continues straight after the newest page")
    }

    func testRefreshOfASinglePageTakesTheNewestPageAndItsCursor() {
        let shown = exchanges(50, through: 1)
        let newest = PrivacyExchangeFeedPage(exchanges: exchanges(52, through: 3), nextCursor: "c2")
        let refreshed = DesktopAuditModel.refreshed(shown: shown, nextCursor: "c0", newest: newest)
        XCTAssertEqual(refreshed.exchanges.map(\.id), exchanges(52, through: 3).map(\.id))
        XCTAssertEqual(refreshed.nextCursor, "c2")
    }
}
