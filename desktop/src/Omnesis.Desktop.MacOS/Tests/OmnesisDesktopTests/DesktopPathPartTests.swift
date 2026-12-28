// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

final class DesktopPathPartTests: XCTestCase {
    func testUnreservedAsciiStaysAsItIs() throws {
        XCTAssertEqual(try pathPart("Source-1.mail_box~2"), "Source-1.mail_box~2")
        XCTAssertEqual(try pathPart("..."), "...")
        XCTAssertEqual(try pathPart(".hidden"), ".hidden")
    }

    func testDelimitersAndEscapesAreEncoded() throws {
        XCTAssertEqual(try pathPart("a/b"), "a%2Fb")
        XCTAssertEqual(try pathPart("?#%&="), "%3F%23%25%26%3D")
        XCTAssertEqual(try pathPart("two words+"), "two%20words%2B")
        XCTAssertEqual(try pathPart("../admin"), "..%2Fadmin")
    }

    func testNonAsciiLettersAreEncodedAsUtf8Bytes() throws {
        XCTAssertEqual(try pathPart("é"), "%C3%A9")
        XCTAssertEqual(try pathPart("ª"), "%C2%AA")
        XCTAssertEqual(try pathPart("名前"), "%E5%90%8D%E5%89%8D")
    }

    func testDotSegmentsAndEmptyValuesAreRefused() {
        for value in ["", ".", ".."] {
            XCTAssertThrowsError(try pathPart(value), "\(value) must not become a path segment")
        }
    }
}
