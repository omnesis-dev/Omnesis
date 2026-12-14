// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor @Observable
private final class RecoveryPresence {
    var shown = true
}

/// The recovery page pushed the way the app pushes it, with the no-status-request seam.
@MainActor
private struct RecoveryProtectionPageFixture: View {
    let store: DesktopStore
    @Bindable var presence: RecoveryPresence
    var body: some View {
        NavigationStack {
            Text("Example settings")
                .desktopPage(isPresented: $presence.shown) { DesktopRecoveryView(loadStatus: false).environment(store) }
        }
    }
}

@MainActor
final class RecoveryProtectionLayoutTests: XCTestCase {
    private var currentCase = ""

    private func wait(
        _ condition: @MainActor () throws -> Bool, file: StaticString = #filePath, line: UInt = #line
    ) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTFail("The awaited page state never appeared for \(currentCase)", file: file, line: line)
        throw URLError(.timedOut)
    }

    private func button(_ label: String, in view: NSView) throws -> DesktopAccessibilityDriver.Element {
        try XCTUnwrap(DesktopAccessibilityDriver.elements(in: view).first {
            $0.accessibilityLabel() == label && $0.accessibilityRole() != .staticText
        }, "No \(label) button")
    }

    private func hasButton(_ label: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: view).contains {
            $0.accessibilityLabel() == label && $0.accessibilityRole() != .staticText
        }
    }

    private func has(_ identifier: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: view).contains { $0.accessibilityIdentifier() == identifier }
    }

    func testRecoveryPagesShowOneClearStateAndPlainErrors() async throws {
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        var completedCases = 0
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            for phase in ["joined", "none", "saved-key", "error", "draft", "saved", "import"] {
                currentCase = phase + " " + appearance.rawValue
                let bridge = RuntimeBridge()
                let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
                store.state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: [
                    "phase": "ready", "mode": phase == "joined" ? "joined" : "home", "homeName": "Maya’s Mac mini",
                ]))
                store.recoveryStatus = try JSONDecoder().decode(
                    DesktopRecoveryStatus.self,
                    from: JSONSerialization.data(withJSONObject: [
                        "available": phase != "joined", "hasEnvelope": phase == "saved-key", "envelopeValid": phase == "saved-key",
                    ])
                )
                if phase == "draft" {
                    store.recoveryDraft = try JSONDecoder().decode(
                        DesktopRecoveryDraft.self,
                        from: JSONSerialization.data(withJSONObject: [
                            "draftId": "example-draft", "expiresAt": Date().timeIntervalSince1970 * 1000 + 300_000,
                            "recoveryCode": "example-private-recovery-code", "envelope": ["example": true],
                        ])
                    )
                }
                if phase == "saved" { store.recoverySaved = true }
                let rawFailure = "recoveryStatus failed: ECONNRESET at bridge.ts:118 (code 57)"
                if phase == "error" { store.failure = rawFailure }
                let presence = RecoveryPresence()
                let hosting = NSHostingView(rootView: RecoveryProtectionPageFixture(store: store, presence: presence)
                    .frame(width: 860, height: 600).omnesisTheme()
                    .environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark))
                hosting.sizingOptions = []
                hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
                let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
                window.isReleasedWhenClosed = false
                window.contentView = hosting
                window.center()
                window.makeKeyAndOrderFront(nil)
                defer { window.close() }
                try await DesktopAccessibilityDriver.materializeOwnedApplication()
                try await wait { try self.has("recovery-protection-content", in: hosting) }
                XCTAssertNil(window.attachedSheet, "Recovery is a page in the window, never a sheet")
                switch phase {
                case "joined":
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("Managed on Maya’s Mac mini", in: hosting))
                    XCTAssertFalse(try hasButton("Create Recovery Key", in: hosting))
                case "none":
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("No recovery key yet", in: hosting))
                    XCTAssertTrue(try button("Create Recovery Key", in: hosting).isAccessibilityEnabled())
                case "saved-key":
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your recovery key is saved", in: hosting))
                    XCTAssertTrue(try button("Replace…", in: hosting).isAccessibilityEnabled())
                case "error":
                    XCTAssertTrue(try has("recovery-protection-error", in: hosting))
                    XCTAssertFalse(try DesktopAccessibilityDriver.contains("ECONNRESET", in: hosting), "Raw errors are logged, never shown")
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis couldn’t check your recovery key.", in: hosting))
                    XCTAssertTrue(try DesktopAccessibilityDriver.element("recovery-check-again", in: hosting).isAccessibilityEnabled())
                    XCTAssertFalse(try hasButton("Create Recovery Key", in: hosting))
                case "draft":
                    XCTAssertFalse(try has("recovery-protection-code", in: hosting))
                    try DesktopAccessibilityDriver.press("recovery-protection-reveal", in: hosting)
                    try await wait { try self.has("recovery-protection-code", in: hosting) }
                    let code = try DesktopAccessibilityDriver.element("recovery-protection-code", in: hosting)
                    XCTAssertEqual(code.accessibilityTextValue() ?? code.accessibilityLabel(), "example-private-recovery-code")
                    XCTAssertFalse(
                        try DesktopAccessibilityDriver.element("recovery-protection-confirm", in: hosting).isAccessibilityEnabled(),
                        "Revealing a code does not satisfy saving and separation"
                    )
                case "saved":
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your recovery key is saved", in: hosting))
                default:
                    XCTAssertTrue(try DesktopAccessibilityDriver.element("recovery-restore", in: hosting).accessibilityPerformPress())
                    try await wait { try self.has("recovery-import-code", in: hosting) }
                    try DesktopAccessibilityDriver.type("example-import-code", into: "recovery-import-code", in: hosting)
                    XCTAssertFalse(
                        try button("Restore Access", in: hosting).isAccessibilityEnabled(),
                        "A typed code does not select or read a recovery file"
                    )
                }
                try await DesktopSnapshotRenderer.captureOwnedWindow(
                    window,
                    output: output,
                    name: "recovery-page-" + phase,
                    appearance: appearance,
                    requireActive: true,
                    whenUnavailable: .continueWithNote
                )
                if phase == "import" {
                    // Cancel leaves only the restore form; the window's Back would leave the whole page.
                    let cancel = try DesktopAccessibilityDriver.element("recovery-import-cancel", in: hosting)
                    XCTAssertEqual(cancel.accessibilityLabel(), "Cancel")
                    try DesktopAccessibilityDriver.press("recovery-import-cancel", in: hosting)
                    try await wait { try !self.has("recovery-import-code", in: hosting) && self.has("recovery-restore", in: hosting) }
                    XCTAssertTrue(try DesktopAccessibilityDriver.element("recovery-restore", in: hosting).accessibilityPerformPress())
                    try await wait { try self.has("recovery-import-code", in: hosting) }
                    let fields = descendants(hosting).compactMap { $0 as? NSTextField }.filter(\.isEditable)
                    XCTAssertEqual(fields.count, 1)
                    XCTAssertTrue(try XCTUnwrap(fields.first).stringValue.isEmpty, "Cancel must clear the local recovery code")
                }
                presence.shown = false
                try await wait { try !self.has("recovery-protection-content", in: hosting) }
                if phase == "draft" { XCTAssertNil(store.recoveryDraft, "Leaving the page cancels an unconfirmed key") }
                XCTAssertNil(bridge.selectedRuntime)
                completedCases += 1
            }
        }
        XCTAssertEqual(completedCases, 14)
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }
}
