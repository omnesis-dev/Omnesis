// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDemo
import XCTest

final class LiveVoiceDemoTests: XCTestCase {
    func testDemoUsesAppleOnlyVoiceTransport() {
        XCTAssertTrue(RealtimeCapability.includedInBuild)
        XCTAssertFalse(Bundle.allFrameworks.contains { $0.bundleURL.lastPathComponent == "WebRTC.framework" })
    }
}
