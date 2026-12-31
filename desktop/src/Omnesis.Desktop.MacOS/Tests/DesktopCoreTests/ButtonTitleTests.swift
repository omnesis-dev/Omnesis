// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import XCTest

final class ButtonTitleTests: XCTestCase {
    func testSharedWordingReadsAsAMacButton() {
        XCTAssertEqual("Save and resync".asButtonTitle, "Save and Resync")
        XCTAssertEqual("Block them".asButtonTitle, "Block Them")
        XCTAssertEqual("I have the Client ID and Client secret".asButtonTitle, "I Have the Client ID and Client Secret")
        XCTAssertEqual("Add an email, domain or phone number".asButtonTitle, "Add an Email, Domain or Phone Number")
        XCTAssertEqual("Show advanced settings (3)".asButtonTitle, "Show Advanced Settings (3)")
    }

    func testTheFirstAndLastWordsAndNamesKeepTheirCapitals() {
        XCTAssertEqual("turn it on".asButtonTitle, "Turn It On")
        XCTAssertEqual("Read all PDFs".asButtonTitle, "Read All PDFs")
        XCTAssertEqual("".asButtonTitle, "")
    }
}
