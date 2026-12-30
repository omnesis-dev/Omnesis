// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class DocumentRelationNameTests: XCTestCase {
    func testARelationReadsAsWords() {
        XCTAssertEqual(AgentTrailLinkFormat.name("same-picture"), "Same picture")
        XCTAssertEqual(AgentTrailLinkFormat.name("part-of-thread"), "Same thread")
        XCTAssertEqual(AgentTrailLinkFormat.name("shares-phone"), "Same phone number")
    }

    /// A newer gateway may record a relation this app has no words for.
    func testAnUnknownRelationIsSpelledOutAndNoneIsNothing() {
        XCTAssertEqual(AgentTrailLinkFormat.name("related_item"), "Related item")
        XCTAssertEqual(AgentTrailLinkFormat.name("sent-from-ship"), "Sent from ship")
        XCTAssertNil(AgentTrailLinkFormat.name(""))
    }
}
