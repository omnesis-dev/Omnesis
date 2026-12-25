// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// The "Notifications are off" strip follows System Settings: coming back to Omnesis reads the
/// permission again, so turning notifications on takes the strip down without reopening the page.
@MainActor
final class DesktopApprovalNotificationsStripTests: XCTestCase {
    private final class Permission {
        var denied = true
        var reads = 0
    }

    func testLibraryRequestsNotificationPermissionBeforeAnyApprovalArrives() async throws {
        for mode in ["home", "joined"] {
            let store = DesktopStore.preview()
            store.state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: [
                "phase": "ready", "mode": mode, "encrypted": true,
                "connection": ["url": "https://library.example.test", "token": "invented-approval-token"],
            ]))
            store.destination = .search
            let notifier = RecordingApprovalNotifier()
            store.approvals.notifier = notifier
            // Exercise the library's permission hook without a live connection or a system prompt.
            store.approvals.pollsAutomatically = true
            let hosting = NSHostingView(rootView: DesktopRootView().environment(store))
            hosting.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
            let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = hosting
            window.makeKeyAndOrderFront(nil)
            defer { window.close() }
            let deadline = ContinuousClock.now + .seconds(3)
            while !notifier.authorizationRequested, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTAssertTrue(notifier.authorizationRequested, mode)
            XCTAssertTrue(store.approvals.waiting.isEmpty)
        }
    }

    func testTurningNotificationsOnInSystemSettingsTakesTheStripDownOnReturn() async throws {
        let store = DesktopStore.preview()
        store.approvals.notifier = RecordingApprovalNotifier()
        let millis = Int64(Date().timeIntervalSince1970 * 1000)
        store.approvals.apply(
            answers: [],
            connections: [AccessPendingRequest(id: "r1", clientName: "Claude", createdAt: millis - 60000, expiresAt: millis + 540_000)],
            deviceRequests: [],
            joinRequests: [],
            watchRequests: [],
            watchChanges: [],
            now: Date()
        )
        let permission = Permission()
        let activations = NotificationCenter()
        let section = DesktopApprovalsSection(
            openedAnswer: .constant(nil),
            openedConnection: .constant(nil),
            openedWatch: .constant(nil),
            notificationsDenied: {
                permission.reads += 1
                return permission.denied
            },
            activations: activations
        )
        let hosting = NSHostingView(rootView: NavigationStack { section }.environment(store))
        hosting.frame = NSRect(x: 0, y: 0, width: 900, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait(for: true, in: hosting)
        XCTAssertEqual(permission.reads, 1)

        permission.denied = false
        activations.post(name: NSApplication.didBecomeActiveNotification, object: nil)
        try await wait(for: false, in: hosting)
        XCTAssertEqual(permission.reads, 2, "Coming back to Omnesis reads the permission once more")
    }

    private func wait(for shown: Bool, in hosting: NSView) async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while ContinuousClock.now < deadline {
            hosting.layoutSubtreeIfNeeded()
            let present = try DesktopAccessibilityDriver.contains("Notifications are off for Omnesis", in: hosting)
            if present == shown { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTFail(shown ? "The strip never appeared" : "The strip stayed after notifications were turned on")
    }
}
