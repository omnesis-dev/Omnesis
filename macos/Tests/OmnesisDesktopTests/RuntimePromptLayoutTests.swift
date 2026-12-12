// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class RuntimePromptLayoutTests: XCTestCase {
    private func wait(_ predicate: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            if try predicate() { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw URLError(.timedOut)
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    /// An open library pushes a runtime question as a page in the same window: its title, message,
    /// every choice and its actions are reachable, and mounting it answers nothing.
    func testPromptPagesKeepLongContentScrollableAndActionsReachable() async throws {
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        var completedCases = 0
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            for kind in ["chooseGateway", "compareCode"] {
                for variant in kind == "compareCode" ? ["compact", "code-only"] : ["compact", "long"] {
                    let long = variant == "long", empty = variant == "code-only"
                    let message: String? = empty ? nil : "Choose the library you set up on your other computer."
                    var payload: [String: Any] = ["id": "invented-prompt", "kind": kind]
                    if let message { payload["message"] = message }
                    let choiceCount = long ? 14 : 2
                    if kind == "chooseGateway" {
                        payload["choices"] = (0 ..< choiceCount).map { [
                            "id": "choice-\($0)",
                            "name": "Maya’s library on example computer \($0 + 1)",
                        ] }
                    }
                    if kind == "compareCode" { payload["code"] = "314159" }
                    let prompt = try JSONDecoder().decode(RuntimeInteraction.self, from: JSONSerialization.data(withJSONObject: payload))
                    let bridge = RuntimeBridge()
                    let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
                    store.interaction = prompt
                    let hosting = NSHostingView(rootView: NavigationStack { Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity)
                        .desktopPage(item: Bindable(store).interaction) { RuntimeInteractionView(interaction: $0).environment(store) } }
                        .omnesisTheme()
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
                    try await wait { try DesktopAccessibilityDriver.elements(in: hosting).contains { $0.accessibilityIdentifier() == "runtime-prompt-cancel" } }
                    XCTAssertNil(window.attachedSheet, "Questions are pages in the window, never sheets")
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains(RuntimeInteractionView.title(for: prompt), in: hosting))
                    if let message {
                        let text = try DesktopAccessibilityDriver.element("runtime-prompt-message", in: hosting)
                        XCTAssertEqual(text.accessibilityTextValue() ?? text.accessibilityLabel(), message)
                    } else {
                        XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: hosting)
                            .contains { $0.accessibilityIdentifier() == "runtime-prompt-message" })
                    }
                    let viewport = window.convertToScreen(window.contentLayoutRect).insetBy(dx: -1, dy: -1)
                    let cancel = try DesktopAccessibilityDriver.element("runtime-prompt-cancel", in: hosting)
                    XCTAssertTrue(cancel.isAccessibilityEnabled())
                    if kind == "compareCode" {
                        let code = try DesktopAccessibilityDriver.element("comparison-code", in: hosting)
                        XCTAssertEqual(code.accessibilityTextValue() ?? code.accessibilityLabel(), "314159")
                        let approve = try DesktopAccessibilityDriver.element("runtime-prompt-approve", in: hosting)
                        XCTAssertTrue(approve.isAccessibilityEnabled())
                        for frame in [code.accessibilityFrame(), approve.accessibilityFrame(), cancel.accessibilityFrame()] {
                            XCTAssertTrue(viewport.contains(frame), "A short question fits without scrolling")
                        }
                    }
                    if long {
                        let scroll = try XCTUnwrap(descendants(hosting).compactMap { $0 as? NSScrollView }.first)
                        let document = try XCTUnwrap(scroll.documentView)
                        XCTAssertGreaterThan(document.bounds.height, scroll.contentView.bounds.height, "Many choices scroll inside the page")
                        let end = document.isFlipped ? document.bounds.maxY - scroll.contentView.bounds.height : document.bounds.minY
                        scroll.contentView.scroll(to: NSPoint(x: 0, y: end))
                        scroll.reflectScrolledClipView(scroll.contentView)
                        try await Task.sleep(for: .milliseconds(100))
                        let lastID = try XCTUnwrap(prompt.choices?.last?.id)
                        let last = try DesktopAccessibilityDriver.element("runtime-prompt-choice-" + lastID, in: hosting)
                        XCTAssertTrue(last.isAccessibilityEnabled())
                        XCTAssertTrue(viewport.contains(last.accessibilityFrame()), "The final choice is reachable by scrolling")
                        XCTAssertEqual(last.accessibilityLabel(), "Maya’s library on example computer \(choiceCount)")
                        let cancelAtEnd = try DesktopAccessibilityDriver.element("runtime-prompt-cancel", in: hosting)
                        XCTAssertTrue(viewport.contains(cancelAtEnd.accessibilityFrame()))
                        scroll.contentView.scroll(to: .zero)
                        scroll.reflectScrolledClipView(scroll.contentView)
                    }
                    XCTAssertEqual(store.interaction, prompt, "Mounting must not respond to, approve or cancel the runtime prompt")
                    XCTAssertNil(bridge.selectedRuntime, "The presentation fixture must not start a runtime")
                    try await DesktopSnapshotRenderer.captureOwnedWindow(
                        window,
                        output: output,
                        name: "runtime-prompt-page-" + kind + "-" + variant,
                        appearance: appearance,
                        requireActive: true,
                        whenUnavailable: .continueWithNote
                    )
                    XCTAssertTrue(try DesktopAccessibilityDriver.element("runtime-prompt-cancel", in: hosting).accessibilityPerformPress())
                    try await wait { store.interaction == nil }
                    XCTAssertNil(bridge.selectedRuntime)
                    completedCases += 1
                }
            }
        }
        XCTAssertEqual(completedCases, 8)
    }
}
