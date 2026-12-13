// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Renders the security hold as a pairing page shows it and the page that explains it, in Light
/// and Dark, with invented evidence.
@MainActor
final class DesktopSecurityHoldRenderTests: XCTestCase {
    private let size = CGSize(width: 1080, height: 740)

    func testHoldBannerOnAPairingPage() async throws {
        let page = DesktopPage(title: "Connect your iPhone") {
            DesktopSecurityHoldBanner(hold: .foreignCertificate) {}
            Text("Install Omnesis on your iPhone.")
        }
        try await DesktopSnapshotRenderer.render(
            NavigationStack { page }.environment(DesktopStore.preview()), name: "security-hold-banner", size: size
        ) { hosting in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("New devices wait for your approval", in: hosting))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Review", in: hosting))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("check your account connection", in: hosting))
        }
    }

    func testHoldPageExplainsEachReasonAndTheWayBack() async throws {
        for (hold, name) in [(DesktopSecurityHold.foreignCertificate, "certificate"), (.changedIssuerRecord, "record")] {
            let page = DesktopSecurityHoldPage(hold: hold, evidence: ["0f1e2d3c4b5a69788796a5b4c3d2e1f0"], context: nil)
            try await DesktopSnapshotRenderer.render(
                NavigationStack { page }.environment(DesktopStore.preview()), name: "security-hold-page-" + name, size: size
            ) { hosting in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(hold.summary, in: hosting))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Copy details", in: hosting))
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Go back to automatic approval", in: hosting))
                for forbidden in ["gateway", "CAA", "relay", "Check again", "Refresh"] {
                    XCTAssertFalse(try DesktopAccessibilityDriver.contains(forbidden, in: hosting), "\(forbidden) must not reach the page")
                }
            }
        }
    }
}
