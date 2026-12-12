// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
private struct RemovalLoginItemFixture: View {
    let store: DesktopStore
    var body: some View { NavigationStack { page } }

    private var page: some View {
        Text("Fictional removal settings")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .desktopPage(isPresented: .constant(true)) { DesktopRemovalView().environment(store) }
    }
}

/// Removing Omnesis turns off starting at sign-in first, and stops before removing when that fails.
@MainActor
final class RemovalLoginItemTests: XCTestCase {
    private enum Failure: Error { case refused }

    private final class Probe {
        var turnedOff = 0
        var status = DesktopAutomaticStartup.Status.enabled
        var refuse = false
    }

    private func startup(_ probe: Probe) -> DesktopAutomaticStartup {
        DesktopAutomaticStartup(read: { probe.status }, register: {}, unregister: {
            probe.turnedOff += 1
            if probe.refuse { throw Failure.refused }
            probe.status = .disabled
        })
    }

    private func wait(_ condition: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw URLError(.timedOut)
    }

    func testTurningOffForRemovalUnregistersOnceAndRereadsTheStatus() throws {
        let probe = Probe()
        let flow = startup(probe)
        flow.refresh()
        XCTAssertEqual(flow.status, .enabled)
        try flow.turnOffForRemoval()
        XCTAssertEqual(probe.turnedOff, 1)
        XCTAssertEqual(flow.status, .disabled)

        probe.status = .enabled
        probe.refuse = true
        XCTAssertThrowsError(try flow.turnOffForRemoval())
        XCTAssertEqual(flow.status, .enabled, "A refused turn-off still shows the real status")
    }

    func testConfirmingRemovalStopsWhenSignInStartupCannotBeTurnedOff() async throws {
        for refuse in [true, false] {
            let probe = Probe()
            probe.refuse = refuse
            let store = DesktopStore(startRuntime: false, automaticStartup: startup(probe), monitorPrerequisites: false)
            store.state = try JSONDecoder().decode(DesktopState.self, from: Data(#"{"phase":"ready","mode":"home"}"#.utf8))
            let hosting = NSHostingView(rootView: RemovalLoginItemFixture(store: store).omnesisTheme())
            hosting.sizingOptions = []
            hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 760)
            let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = hosting
            window.makeKeyAndOrderFront(nil)
            defer {
                window.contentView = nil
                window.close()
            }
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait { try DesktopAccessibilityDriver.elements(in: hosting).contains { $0.accessibilityIdentifier() == "removal-confirm" } }
            // The primary asks the runtime to review the removal; the reviewed plan then opens the native confirmation.
            try DesktopAccessibilityDriver.press("removal-confirm", in: hosting)
            XCTAssertEqual(probe.turnedOff, 0, "Reviewing never changes anything")
            store.failure = nil
            store.removalPlan = try JSONDecoder().decode(DesktopRemovalPlan.self, from: JSONSerialization.data(withJSONObject: [
                "available": true, "mode": "keep-data", "confirmationId": String(repeating: "a", count: 64),
                "summary": "Stop Omnesis and keep its library.", "dataKept": true, "keyKept": true,
            ]))
            try await wait { window.attachedSheet != nil }
            let dialog = try XCTUnwrap(window.attachedSheet?.contentView)
            let confirm = try XCTUnwrap(DesktopAccessibilityDriver.elements(in: dialog).first {
                $0.accessibilityRole() == .button && $0.accessibilityLabel() == "Remove Omnesis"
            })
            XCTAssertTrue(confirm.accessibilityPerformPress())
            try await wait { window.attachedSheet == nil }
            XCTAssertEqual(probe.turnedOff, 1, "One confirmation turns sign-in startup off exactly once")
            if refuse {
                let message = "Omnesis couldn’t turn off Open at Login. Turn it off in Login Items, then try again."
                try await wait { (try? DesktopAccessibilityDriver.contains(message, in: hosting)) == true }
                XCTAssertNil(store.failure, "No removal command is sent while sign-in startup is still on")
                XCTAssertTrue(try DesktopAccessibilityDriver.elements(in: hosting).contains {
                    $0.accessibilityRole() == .button && $0.accessibilityLabel() == "Open Login Items"
                })
            } else {
                // Without a running service, the removal command itself reports why it could not be sent.
                try await wait { store.failure != nil }
                XCTAssertEqual(store.automaticStartup.status, .disabled)
            }
        }
    }
}
