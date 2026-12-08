// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
@testable import DesktopCore
import Foundation
import XCTest

final class BackgroundPeerTrustTests: XCTestCase {
    func testConnectedPeerIsNamedByItsAuditToken() throws {
        var pair: [Int32] = [-1, -1]
        XCTAssertEqual(socketpair(AF_UNIX, SOCK_STREAM, 0, &pair), 0)
        defer { pair.forEach { Darwin.close($0) } }
        var token = audit_token_t()
        var size = socklen_t(MemoryLayout<audit_token_t>.size)
        XCTAssertEqual(getsockopt(pair[0], SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size), 0)
        XCTAssertEqual(DesktopBackgroundPeerTrust.auditTokenPID(token), getpid())
    }

    func testUnsignedTestRunnerIsNotTrustedAsAnyPeer() throws {
        var pair: [Int32] = [-1, -1]
        XCTAssertEqual(socketpair(AF_UNIX, SOCK_STREAM, 0, &pair), 0)
        defer { pair.forEach { Darwin.close($0) } }
        for kind in [DesktopBackgroundPeerTrust.Kind.helper, .client, .observer, .safariExtension] {
            XCTAssertThrowsError(try DesktopBackgroundPeerTrust.peer(socket: pair[0], kind: kind))
        }
        XCTAssertThrowsError(try DesktopBackgroundPeerTrust.peer(socket: pair[0], kind: .helper, expectedPID: getpid() + 1))
    }

    func testRuntimeClientMustRunFromThisUsersRuntimeStore() throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-peer-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: base) }
        let store = base.appendingPathComponent("store", isDirectory: true)
        let elsewhere = base.appendingPathComponent("elsewhere", isDirectory: true)
        let identity = String(repeating: "ab", count: 32)
        for root in [store, elsewhere] {
            try FileManager.default.createDirectory(at: root.appendingPathComponent(identity), withIntermediateDirectories: true)
        }
        let launcher = store.appendingPathComponent(identity).appendingPathComponent("runtime-exec")
        XCTAssertTrue(DesktopBackgroundPeerTrust.isPublishedRuntimeLauncher(launcher, runtimeRoot: store))
        // A signed launcher copied into any folder named like a runtime is not a client.
        let copied = elsewhere.appendingPathComponent(identity).appendingPathComponent("runtime-exec")
        XCTAssertFalse(DesktopBackgroundPeerTrust.isPublishedRuntimeLauncher(copied, runtimeRoot: store))
        XCTAssertFalse(DesktopBackgroundPeerTrust.isPublishedRuntimeLauncher(
            store.appendingPathComponent(identity).appendingPathComponent("node"),
            runtimeRoot: store
        ))
        XCTAssertFalse(DesktopBackgroundPeerTrust.isPublishedRuntimeLauncher(
            store.appendingPathComponent(String(repeating: "AB", count: 32)).appendingPathComponent("runtime-exec"),
            runtimeRoot: store
        ))
        XCTAssertFalse(DesktopBackgroundPeerTrust.isPublishedRuntimeLauncher(
            store.appendingPathComponent("abc").appendingPathComponent("runtime-exec"),
            runtimeRoot: store
        ))
        // A store reached through a link is still the same store.
        let alias = base.appendingPathComponent("alias")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: store)
        XCTAssertTrue(DesktopBackgroundPeerTrust.isPublishedRuntimeLauncher(launcher, runtimeRoot: alias))
    }
}
