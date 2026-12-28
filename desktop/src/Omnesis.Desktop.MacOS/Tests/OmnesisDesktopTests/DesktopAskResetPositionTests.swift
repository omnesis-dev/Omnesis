// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import XCTest

private final class ResetPositionDocument: NSView {
    override var isFlipped: Bool {
        true
    }
}

extension DesktopAskNativePositionTests {
    func testShortTranscriptKeepsTheNativeTopInsetAsActivityChangesHeight() async throws {
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 800, height: 500))
        scroll.automaticallyAdjustsContentInsets = false
        scroll.contentInsets = NSEdgeInsets(top: 52, left: 0, bottom: 0, right: 0)
        let document = ResetPositionDocument(frame: NSRect(x: 0, y: 0, width: 800, height: 200))
        let source = AskLiveScrollView(frame: document.bounds)
        let controller = AskTranscriptScroller()
        source.controller = controller
        controller.attach(source, displayScale: 1, snapshotChanged: { _ in })
        document.addSubview(source)
        scroll.documentView = document
        let window = NSWindow(contentRect: scroll.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = scroll
        window.makeKeyAndOrderFront(nil)
        defer {
            controller.detach(source)
            window.close()
        }
        let clip = scroll.contentView
        clip.scroll(to: NSPoint(x: 0, y: -scroll.contentInsets.top))
        let top = clip.bounds.minY
        for height: CGFloat in [160, 250, 180] {
            document.setFrameSize(NSSize(width: 800, height: height))
            XCTAssertTrue(source.transcriptFits)
            source.scrollToDocumentEnd()
            try await Task.sleep(for: .milliseconds(20))
            XCTAssertEqual(clip.bounds.minY, top, accuracy: 0.5)
        }
    }

    func testConversationResetAtTheUnchangedNativeEndKeepsTheNextReaderMove() async throws {
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 800, height: 500))
        let document = ResetPositionDocument(frame: NSRect(x: 0, y: 0, width: 800, height: 1600))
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
        defer { controller.detach(source)
            source.controller = nil
            window.contentView = nil
            window.close()
        }
        let clip = scroll.contentView
        let pixel = 1 / window.backingScaleFactor
        func gap() -> CGFloat {
            document.bounds.maxY - clip.bounds.maxY
        }
        let deadline = ContinuousClock.now + .seconds(15)
        while gap() > pixel, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertLessThanOrEqual(gap(), pixel)
        let height = document.bounds.height
        let originalEnd = clip.bounds.minY
        // This is the production conversation-reset operation, with the real native end already unchanged.
        controller.resetConversation()
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertEqual(document.bounds.height, height, accuracy: pixel)
        XCTAssertEqual(clip.bounds.minY, originalEnd, accuracy: pixel)
        XCTAssertTrue(controller.followsEnd)
        let earlier = originalEnd - clip.bounds.height / 2
        XCTAssertGreaterThan(originalEnd - earlier, 44)
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: earlier))
        scroll.reflectScrolledClipView(clip)
        for _ in 0 ..< 3 {
            try await Task.sleep(for: .milliseconds(20))
            XCTAssertEqual(
                clip.bounds.minY,
                earlier,
                accuracy: pixel,
                "An unchanged-end reset must retain a physical prior before reader input"
            )
            XCTAssertGreaterThan(gap(), 44)
            XCTAssertFalse(controller.followsEnd)
        }
        XCTAssertFalse(try XCTUnwrap(projection).following, "The read-only UI projection must receive the reader's choice")
    }
}
