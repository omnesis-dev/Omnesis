// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

final class ModelReasonTests: XCTestCase {
    func testAReasonTheGatewayNamesIsSaidInTheAppsWords() throws {
        let raw = "gateway sentence"
        for code in ["service_removed", "api_key_missing", "model_not_downloaded", "remote_inference_disabled"] {
            let assignment = ResolvedAssignment(kind: "http", available: false, reason: raw, reasonCode: code)
            XCTAssertNotEqual(assignment.plainReason, raw, code)
            XCTAssertTrue(assignment.saysWhatToDo, code)
        }
        let newer = ResolvedAssignment(kind: "http", available: false, reason: raw, reasonCode: "something_newer")
        XCTAssertEqual(newer.plainReason, raw)
        XCTAssertFalse(newer.saysWhatToDo)
        XCTAssertNil(ResolvedAssignment(kind: "http", available: false, reason: "").plainReason)

        let json = Data(#"{"state":"unavailable","reason":"gateway sentence","reasonCode":"service_removed"}"#.utf8)
        let said = "The service this used was removed. Choose another model."
        let search = try JSONDecoder().decode(ImageSearchStatus.self, from: json)
        XCTAssertEqual(search.plainReason, said)
        XCTAssertTrue(search.saysWhatToDo)
        let captions = try JSONDecoder().decode(ImageCaptionsStatus.self, from: json)
        XCTAssertEqual(captions.plainReason, said)
        XCTAssertTrue(captions.saysWhatToDo)
        XCTAssertEqual(captions.summary, "Pictures can't be described right now.", "The owner has to choose: no retry is promised")
    }
}
