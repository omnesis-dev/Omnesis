// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(UIKit)
@testable import Omnesis
import XCTest

@available(iOS 17.0, *)
final class PrivacyPolicyTextTests: XCTestCase {
    @MainActor
    func testAHeadingThatRepeatsThePageTitleIsLeftOut() {
        XCTAssertEqual(
            PrivacyPolicyText.underTitle("# Everyday policy\n\nShare summaries.", title: "Everyday Policy"),
            "Share summaries."
        )
        XCTAssertEqual(PrivacyPolicyText.underTitle("# Everyday policy", title: "Everyday policy"), "")
    }

    @MainActor
    func testAnyOtherOpeningStays() {
        for text in ["# Travel rules\n\nAsk first.", "## Everyday policy\nAsk first.", "Everyday policy\nAsk first.", ""] {
            XCTAssertEqual(PrivacyPolicyText.underTitle(text, title: "Everyday policy"), text)
        }
    }
}
#endif
