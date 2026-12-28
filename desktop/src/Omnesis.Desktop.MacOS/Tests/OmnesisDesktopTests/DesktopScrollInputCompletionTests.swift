// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import XCTest

@MainActor
final class DesktopScrollInputCompletionTests: XCTestCase {
    func testLocalGestureWaitsForActualAsynchronousNativeMovement() async throws {
        let scroll = DeferredInputScrollView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        scroll.hasVerticalScroller = true
        let document = FlippedDocument(frame: NSRect(x: 0, y: 0, width: 380, height: 575))
        scroll.documentView = document
        let window = NSWindow(contentRect: scroll.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = scroll
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        window.contentView?.layoutSubtreeIfNeeded()
        let clip = scroll.contentView
        clip.scroll(to: NSPoint(x: 0, y: document.bounds.maxY - clip.bounds.height))
        scroll.reflectScrolledClipView(clip)
        let initial = clip.bounds.minY
        XCTAssertGreaterThan(initial, 0)
        var failure: Error?
        do {
            try await DesktopScrollInput.scrollUp(scroll, in: window, evidence: "deferred-native-local-scroll")
        } catch { failure = error }
        let returnedBeforeForwarding = scroll.forwardedEventCount == 0
        let deadline = ContinuousClock.now + .seconds(8)
        while scroll.forwardedEventCount != 4 || clip.bounds.minY >= initial, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        print(
            "DEFERRED_NATIVE_SCROLL returnedBeforeForwarding=\(returnedBeforeForwarding) forwarded=\(scroll.forwardedEventCount) before=\(initial) after=\(clip.bounds.minY) helperError=\(String(describing: failure))"
        )
        XCTAssertEqual(scroll.forwardedEventCount, 4, "All original native gesture phases must reach AppKit")
        XCTAssertEqual(scroll.forwardedPhases, [.began, .changed, .changed, .ended])
        XCTAssertLessThan(clip.bounds.minY, initial, "Real AppKit input must move the actual native viewport")
        XCTAssertNil(failure, "The helper must await actual native movement rather than its packet pacing interval")
        XCTAssertFalse(returnedBeforeForwarding, "Input delivery completion must precede a successful helper return")
    }
}

@MainActor
private final class FlippedDocument: NSView {
    override var isFlipped: Bool {
        true
    }
}

/// Delay only the fixture's native input boundary; AppKit receives every original event in order.
@MainActor
private final class DeferredInputScrollView: NSScrollView {
    private var pending: [NSEvent] = []
    private var forwardingScheduled = false
    private(set) var forwardedEventCount = 0
    private(set) var forwardedPhases: [NSEvent.Phase] = []

    override func scrollWheel(with event: NSEvent) {
        pending.append(event)
        guard !forwardingScheduled else { return }
        forwardingScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(100)) { [weak self] in
            self?.forwardInput()
        }
    }

    private func forwardInput() {
        for event in pending {
            super.scrollWheel(with: event)
            forwardedEventCount += 1
            forwardedPhases.append(event.phase)
        }
        pending.removeAll()
        forwardingScheduled = false
    }
}
