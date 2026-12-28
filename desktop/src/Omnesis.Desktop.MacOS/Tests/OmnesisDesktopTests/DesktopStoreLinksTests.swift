// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

final class DesktopStoreLinksTests: XCTestCase {
    /// The phone pages send people to the public store listings, never a test track.
    func testPhoneAppLinksArePublicStoreListings() {
        XCTAssertEqual(DesktopStoreLinks.iPhone.host, "apps.apple.com")
        XCTAssertEqual(DesktopStoreLinks.android.host, "play.google.com")
        XCTAssertTrue(DesktopStoreLinks.android.path.hasPrefix("/store/apps/details"))
        XCTAssertEqual(
            URLComponents(url: DesktopStoreLinks.android, resolvingAgainstBaseURL: false)?
                .queryItems?.first { $0.name == "id" }?.value,
            "dev.omnesis.android"
        )
    }
}
