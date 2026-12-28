// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import XCTest

@MainActor
final class DesktopAccessibilitySubtreeTests: XCTestCase {
    func testOwnedSubtreeExcludesSiblingControlsWhileWindowInspectionIncludesThem() async throws {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 500, height: 160))
        let left = NSView(frame: NSRect(x: 0, y: 0, width: 240, height: 160))
        let right = NSView(frame: NSRect(x: 250, y: 0, width: 240, height: 160))
        root.setAccessibilityElement(true)
        root.setAccessibilityRole(.group)
        root.setAccessibilityChildren([left, right])
        for (container, identifier) in [(left, "subtree-left-control"), (right, "subtree-right-control")] {
            let label = NSTextField(labelWithString: "Fictional row label")
            label.setAccessibilityIdentifier(identifier)
            label.frame = NSRect(x: 12, y: 20, width: 200, height: 24)
            container.setAccessibilityElement(true)
            container.setAccessibilityRole(.group)
            container.setAccessibilityChildren([label])
            container.addSubview(label)
            root.addSubview(container)
        }
        let window = NSWindow(contentRect: root.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = root
        window.makeKeyAndOrderFront(nil)
        defer { window.contentView = nil
            window.close()
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        let scoped = try DesktopAccessibilityDriver.elements(in: left, includingOwnedWindow: false)
            .compactMap { $0.accessibilityIdentifier() }
        XCTAssertTrue(scoped.contains("subtree-left-control"))
        XCTAssertFalse(scoped.contains("subtree-right-control"), "A row must not find a control in its sibling row")
        let wholeWindow = try DesktopAccessibilityDriver.elements(in: left).compactMap { $0.accessibilityIdentifier() }
        XCTAssertTrue(wholeWindow.contains("subtree-left-control"))
        XCTAssertTrue(wholeWindow.contains("subtree-right-control"), "Default control inspection retains its exact owned window")
    }
}
