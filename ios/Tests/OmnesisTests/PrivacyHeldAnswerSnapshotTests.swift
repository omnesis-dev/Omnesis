// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// The screens an owner decides a held answer on, with an answer written in Markdown.
extension PreviewSnapshotTests {
    func testAuditAgentFilter() {
        snapshot(
            AuditAgentPicker.preview,
            name: "audit-agent-filter",
            size: CGSize(width: 284, height: 192),
            ignoresSafeArea: true
        )
    }

    func testPrivacyHeldAnswerMarkdown() {
        snapshot(
            NavigationStack { PrivacyApprovalRoute(previewDetail: PreviewMocks.privacyMarkdownApproval) }
                .environment(AppStore.preview()),
            name: "111sm-privacy-held-answer-markdown",
            size: CGSize(width: 393, height: 1500)
        )
    }

    /// The draft and the shorter answer held for the decision are both on screen, each under its own label.
    func testPrivacyHeldAnswerBesideItsDraft() {
        snapshot(
            NavigationStack { PrivacyExchangeDetailView(previewExchange: PreviewMocks.privacyShortenedAnswerExchange) }
                .environment(AppStore.preview()),
            name: "111sn-privacy-held-answer-beside-draft",
            size: CGSize(width: 393, height: 1900)
        )
    }
}
