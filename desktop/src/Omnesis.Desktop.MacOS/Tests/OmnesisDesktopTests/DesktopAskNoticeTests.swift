// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
@testable import OmnesisDesktop
import XCTest

/// What Ask says about a model that does not answer, and about researchers at work.
@MainActor
final class DesktopAskNoticeTests: XCTestCase {
    private func model(_ name: String, _ provider: String, available: Bool = false, configured: Bool = true) -> ModelDisplay {
        ModelDisplay(providerId: "example", providerLabel: provider, modelName: name, available: available, configured: configured)
    }

    func testAChosenModelThatDoesNotAnswerIsNamed() {
        XCTAssertEqual(
            AskModelHeader.notResponding(model("fictional-chat", "Home server")),
            "fictional-chat from Home server isn’t responding."
        )
        XCTAssertEqual(AskModelHeader.notResponding(model("fictional-chat (GGUF)", "Local")), "fictional-chat isn’t responding.")
        XCTAssertEqual(AskModelHeader.notResponding(model("", "Home server")), "Home server isn’t responding.")
        XCTAssertNil(AskModelHeader.notResponding(model("fictional-chat", "Home server", available: true)))
        XCTAssertNil(AskModelHeader.notResponding(model("", "", configured: false)), "No model is chosen, so none is named")
    }

    func testAFinishedResearcherSaysSo() {
        XCTAssertEqual(AskResearch.status("running", documents: 2), "Reading 2 documents")
        XCTAssertEqual(AskResearch.status("complete", documents: 2), "Done · 2 documents")
        XCTAssertEqual(AskResearch.status("complete", documents: 1), "Done · 1 document")
        XCTAssertEqual(AskResearch.status("budget_exhausted", documents: 1), "Stopped at its limit")
    }
}
