// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import XCTest

private final class ClipResizeDocument: NSView {
    override var isFlipped: Bool {
        true
    }
}

private final class ClipResizeFrames: @unchecked Sendable {
    private let lock = NSLock()
    private var heights: [CGFloat] = []
    func record(_ height: CGFloat) {
        lock.withLock { if heights.count < 32 { heights.append(height) } }
    }

    var values: [CGFloat] {
        lock.withLock { heights }
    }
}

@MainActor
final class DesktopAskClipResizeTests: XCTestCase {
    func testFrameOnlyNativeViewportResizeKeepsTheEndAndPreservesAnEarlierReader() async throws {
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 800, height: 500))
        let document = ClipResizeDocument(frame: NSRect(x: 0, y: 0, width: 800, height: 1600))
        let label = NSTextField(labelWithString: "Fictional conversation content")
        label.frame = NSRect(x: 20, y: 20, width: 400, height: 24)
        document.addSubview(label)
        let source = AskLiveScrollView(frame: NSRect(x: 0, y: 0, width: 1, height: 1))
        let controller = AskTranscriptScroller()
        var projection: AskTranscriptSnapshot?
        source.controller = controller
        controller.attach(source, displayScale: 1, snapshotChanged: { projection = $0 })
        document.addSubview(source)
        scroll.documentView = document
        let window = NSWindow(contentRect: scroll.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = scroll
        window.makeKeyAndOrderFront(nil)
        defer {
            controller.detach(source)
            source.controller = nil
            window.contentView = nil
            window.close()
        }
        let clip = scroll.contentView
        let pixel = 1 / window.backingScaleFactor
        let frames = ClipResizeFrames()
        clip.postsFrameChangedNotifications = true
        let frameObserver = NotificationCenter.default.addObserver(
            forName: NSView.frameDidChangeNotification, object: clip, queue: .main
        ) { _ in MainActor.assumeIsolated { frames.record(clip.bounds.height) } }
        defer { NotificationCenter.default.removeObserver(frameObserver) }
        var facts: [[String: Any]] = []
        func gap() -> CGFloat {
            document.bounds.maxY - clip.bounds.maxY
        }
        func record(_ stage: String) throws {
            facts.append([
                "stage": stage, "gap": gap(), "origin": clip.bounds.minY,
                "viewportHeight": clip.bounds.height, "documentHeight": document.bounds.height,
                "observedViewportHeight": controller.snapshot.geometry?.viewportHeight as Any? ?? NSNull(),
                "following": controller.followsEnd, "nativeFrameHeights": frames.values,
            ])
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
                .write(to: output.appendingPathComponent("chat-frame-only-viewport-resize.txt"))
        }
        func wait(_ stage: String, _ condition: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(15)
            var reached = false
            while ContinuousClock.now < deadline {
                if condition(), condition() { reached = true
                    break
                }
                try await Task.sleep(for: .milliseconds(20))
            }
            reached = reached && ContinuousClock.now < deadline
            try record(stage)
            XCTAssertTrue(reached, "The real frame-only viewport resize must reach: " + stage)
            if !reached { throw NSError(domain: "ClipResizeFixture", code: 1) }
        }
        try await wait("initial-native-end") { gap() <= pixel }
        let initialHeight = clip.bounds.height
        let initialDocumentHeight = document.bounds.height
        // Reproduce native frame-only delivery with an actual window resize, never a fabricated notification.
        let originalBoundsNotifications = clip.postsBoundsChangedNotifications
        clip.postsBoundsChangedNotifications = false
        defer { clip.postsBoundsChangedNotifications = originalBoundsNotifications }
        window.setContentSize(NSSize(width: 800, height: 420))
        try await wait("native-viewport-shrank") { clip.bounds.height < initialHeight - 44 && !frames.values.isEmpty }
        XCTAssertEqual(document.bounds.height, initialDocumentHeight, accuracy: pixel)
        try await wait("frame-only-shrink-keeps-native-end") {
            gap() <= pixel && abs((controller.snapshot.geometry?.viewportHeight ?? 0) - clip.bounds.height) <= pixel
        }
        XCTAssertTrue(controller.followsEnd)
        clip.postsBoundsChangedNotifications = true
        let earlier = clip.bounds.minY - clip.bounds.height / 2
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: earlier))
        scroll.reflectScrolledClipView(clip)
        try await wait("actual-reader-away") { !controller.followsEnd && gap() > 44 }
        clip.postsBoundsChangedNotifications = false
        let beforeResize = clip.bounds.minY
        window.setContentSize(NSSize(width: 800, height: 360))
        try await wait("earlier-reader-observes-frame-only-shrink") {
            abs((controller.snapshot.geometry?.viewportHeight ?? 0) - clip.bounds.height) <= pixel
        }
        for _ in 0 ..< 3 {
            try await Task.sleep(for: .milliseconds(20))
            XCTAssertEqual(clip.bounds.minY, beforeResize, accuracy: pixel)
            XCTAssertGreaterThan(gap(), 44)
            XCTAssertFalse(controller.followsEnd)
        }
        XCTAssertFalse(try XCTUnwrap(projection).following)
        try record("earlier-reader-retained")
    }
}
