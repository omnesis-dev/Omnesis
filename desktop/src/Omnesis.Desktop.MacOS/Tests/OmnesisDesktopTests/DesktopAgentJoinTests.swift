// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop
import XCTest

@MainActor
final class DesktopAgentJoinTests: XCTestCase {
    private func device(_ id: String, _ kind: String = "agent", revoked: Bool = false) -> String {
        #"{"id":"\#(id)","name":"\#(id)","kind":"\#(kind)","revokedAt":\#(revoked ? "1" : "null")}"#
    }

    private func roster(_ rows: String...) -> PortalFixture.Reply {
        .json(#"{"items":[\#(rows.joined(separator: ","))]}"#)
    }

    func testOnlyAnAgentThatWasNotThereBeforeCounts() async throws {
        let reply = Locked(roster(device("old")))
        let fixture = try PortalFixture { _ in reply.withLock { $0 } }
        defer { fixture.cleanup() }
        let context = DesktopAPIContext(api: fixture.api, id: 1)
        let join = DesktopAgentJoin()
        await join.begin(context)
        XCTAssertNil(join.joined)
        reply.withLock { $0 = roster(device("old"), device("phone", "ios"), device("gone", revoked: true)) }
        await join.refresh()
        XCTAssertNil(join.joined, "A phone and a removed agent are not the one that joins")
        await join.begin(context)
        reply.withLock { $0 = roster(device("old"), device("new")) }
        await join.refresh()
        XCTAssertEqual(join.joined?.id, "new", "The next code of the same page keeps who was there first")
    }

    func testAFailedReadSaysNothingAboutWhoWasThere() async throws {
        let reply = Locked(PortalFixture.Reply.status(500))
        let fixture = try PortalFixture { _ in reply.withLock { $0 } }
        defer { fixture.cleanup() }
        let join = DesktopAgentJoin()
        await join.begin(DesktopAPIContext(api: fixture.api, id: 1))
        reply.withLock { $0 = roster(device("there")) }
        await join.refresh()
        XCTAssertNil(join.joined)
    }
}
