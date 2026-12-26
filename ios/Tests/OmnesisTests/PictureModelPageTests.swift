// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
@testable import Omnesis
import XCTest

/// What the page of a model role says and offers.
@available(iOS 17.0, *)
@MainActor
final class PictureModelPageTests: XCTestCase {
    /// The gateway describes its roles in English only.
    func testAKnownRoleIsNamedByTheAppAndAnUnknownOneByTheGateway() {
        let known = CapabilityMeta(role: "embedder", title: "From the gateway", description: "From the gateway", icon: "search")
        XCTAssertEqual(known.localizedTitle, String(localized: "Embedder"))
        XCTAssertNotEqual(known.localizedDescription, "From the gateway")
        let unknown = CapabilityMeta(role: "someday", title: "Someday", description: "Not yet known.", icon: "bot")
        XCTAssertEqual(unknown.localizedTitle, "Someday")
        XCTAssertEqual(unknown.localizedDescription, "Not yet known.")
        XCTAssertEqual(ModelManagement.roleLabel("someday"), "someday")
    }

    // MARK: - Pictures

    func testOlderPicturesWaitForAModelOnlyOnThePageOfDescriptions() {
        let off = ImageCaptionsStatus(state: .off, images: 3410)
        let ready = ImageCaptionsStatus(state: .ready, described: 3410, images: 3410)
        let describer = PictureModelSections.describerRole
        XCTAssertFalse(PictureModelSections.offersOlderPictures(role: describer, descriptions: off))
        XCTAssertTrue(PictureModelSections.offersOlderPictures(role: describer, descriptions: ready))
        XCTAssertTrue(PictureModelSections.offersOlderPictures(role: ImageSearchProgressRows.role, descriptions: off))
    }

    func testAnAddressIsNeverHyphenated() {
        let line = RecipientLine.unhyphenated("Sent to ai.example, which runs m-2.", addresses: ["ai.example", nil, "m-2", ""])
        XCTAssertEqual(line.replacingOccurrences(of: "\u{2060}", with: ""), "Sent to ai.example, which runs m-2.")
        XCTAssertTrue(line.contains("a\u{2060}i\u{2060}.\u{2060}e"))
        XCTAssertTrue(line.hasPrefix("Sent to "))
    }
}
#endif
