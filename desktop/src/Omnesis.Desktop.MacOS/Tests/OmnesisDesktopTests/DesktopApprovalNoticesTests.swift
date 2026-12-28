// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import OmnesisDesktop
import UserNotifications
import XCTest

final class DesktopApprovalNoticesTests: XCTestCase {
    func testAssistantAskingToConnectAlwaysShowsABannerWithSound() {
        XCTAssertEqual(DesktopApprovalNotifications.presentation(for: .connection), [.banner, .list, .sound])
    }

    func testHeldAnswersAlsoShowABannerWithSoundWhileOmnesisIsInFront() {
        XCTAssertEqual(DesktopApprovalNotifications.presentation(for: .answer), [.banner, .list, .sound])
    }

    func testEveryOtherKindOnlyJoinsTheListWhileOmnesisIsInFront() {
        for kind in DesktopApprovalKind.allCases where kind != .connection && kind != .answer {
            XCTAssertEqual(DesktopApprovalNotifications.presentation(for: kind), [.list], "\(kind)")
        }
        XCTAssertEqual(DesktopApprovalNotifications.presentation(for: nil), [.list])
    }

    func testConnectionNotificationIdentifierRoundTripsToItsKind() {
        let target = DesktopApprovalTarget(kind: .connection, id: "request-1")
        XCTAssertEqual(DesktopApprovalTarget(notificationIdentifier: target.notificationIdentifier)?.kind, .connection)
    }
}
