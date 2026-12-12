// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

private final class PendingEndLiveCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func record() {
        lock.withLock { count += 1 }
    }

    var value: Int {
        lock.withLock { count }
    }
}

extension DesktopAskNativePositionTests {
    func testActualReaderClipMoveCancelsAnAlreadyQueuedJumpBeforeItCanMoveTheViewport() async throws {
        let chat = DesktopChat()
        let paragraph = "This fictional planning note describes a draft, its review, and the next step. Its words wrap across several lines. "
        var messages: [ChatMessage] = []
        for index in 0 ..< 15 {
            messages.append(.user(parts: [.text("Fictional pending-end question \(index)")]))
            messages.append(.assistant(parts: [.text("Fictional planning note \(index). \(paragraph)")]))
        }
        await chat.engine.applyHostedSession(CreateSessionResponse(
            sessionId: "pending-end-fixture", model: "fictional-scripted", backend: "fixture", title: "Fictional planning",
            messages: messages
        ))
        await chat.engine.receiveHostedEvent(.messageStart(sessionId: "pending-end-fixture", messageId: "fixture-live"))
        await chat.engine.receiveHostedEvent(.textDelta(sessionId: "pending-end-fixture", messageId: "fixture-live", delta: paragraph))
        let hosting = NSHostingView(rootView: DesktopAskView(initialChat: chat).environment(DesktopStore.preview()))
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { chat.detach()
            window.contentView = nil
            window.close()
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        func scrollViews(_ view: NSView) -> [NSScrollView] {
            (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrollViews)
        }
        let pixel = 1 / window.backingScaleFactor
        var target: NSScrollView?
        var facts: [[String: Any]] = []
        func gap(_ scroll: NSScrollView) -> CGFloat {
            guard let document = scroll.documentView else { return .infinity }
            return document.isFlipped ? document.bounds.maxY - scroll.contentView.bounds.maxY : scroll.contentView.bounds.minY - document
                .bounds.minY
        }
        func jumpPresent() -> Bool {
            (try? DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting)) != nil
        }
        func atEnd(_ scroll: NSScrollView) -> Bool {
            // Accessibility can realize lazy rows, so measure their physical end after the lookup.
            let jumpAbsent = !jumpPresent()
            return gap(scroll) <= 44 && jumpAbsent
        }
        func record(_ stage: String) throws {
            facts.append([
                "stage": stage,
                "origin": target?.contentView.bounds.minY as Any? ?? NSNull(),
                "gap": target.map(gap) as Any? ?? NSNull(),
                "documentHeight": target?.documentView?.bounds.height as Any? ?? NSNull(),
                "jumpPresent": jumpPresent(),
            ])
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
                .write(to: output.appendingPathComponent("chat-pending-end-reader-input.txt"))
        }
        func wait(_ stage: String, _ condition: () throws -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(15)
            var reached = false
            // A layout read can invalidate the next sample; retry within the same deadline.
            while ContinuousClock.now < deadline {
                if try condition(), try condition() { reached = true
                    break
                }
                try await Task.sleep(for: .milliseconds(20))
            }
            reached = reached && ContinuousClock.now < deadline
            try record(stage)
            XCTAssertTrue(reached, "The real queued-end flow must reach: " + stage)
            if !reached { throw NSError(domain: "PendingEndFixture", code: 1) }
        }
        try await wait("initial-overflow") {
            hosting.layoutSubtreeIfNeeded()
            return scrollViews(hosting).contains { ($0.documentView?.bounds.height ?? 0) > $0.contentView.bounds.height + 40 }
        }
        let ax = try DesktopAccessibilityDriver.element("chat-transcript", in: hosting).accessibilityFrame()
        let matches = scrollViews(hosting).filter {
            let frame = window.convertToScreen($0.convert($0.bounds, to: nil))
            return $0.window === window && abs(frame.minX - ax.minX) <= pixel && abs(frame.minY - ax.minY) <= pixel &&
                abs(frame.width - ax.width) <= pixel && abs(frame.height - ax.height) <= pixel
        }
        XCTAssertEqual(matches.count, 1)
        let scroll = try XCTUnwrap(matches.first)
        target = scroll
        let live = PendingEndLiveCounter()
        let tokens = [
            NSScrollView.willStartLiveScrollNotification,
            NSScrollView.didLiveScrollNotification,
            NSScrollView.didEndLiveScrollNotification,
        ].map { name in
            NotificationCenter.default.addObserver(forName: name, object: scroll, queue: .main) { _ in live.record() }
        }
        defer { tokens.forEach { NotificationCenter.default.removeObserver($0) } }
        try await wait("initial-native-end") { atEnd(scroll) }
        let clip = scroll.contentView
        let firstEarlier = max(0, clip.bounds.minY - clip.bounds.height / 2)
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: firstEarlier))
        scroll.reflectScrolledClipView(clip)
        try await wait("first-real-reader-away") { gap(scroll) > 44 && jumpPresent() }
        let beforeGrowth = clip.bounds.minY
        let oldHeight = try XCTUnwrap(scroll.documentView).bounds.height
        await chat.engine.receiveHostedEvent(.textDelta(
            sessionId: "pending-end-fixture",
            messageId: "fixture-live",
            delta: String(repeating: paragraph, count: 24)
        ))
        try await wait("real-engine-tail-growth") { (scroll.documentView?.bounds.height ?? 0) > oldHeight }
        XCTAssertEqual(clip.bounds.minY, beforeGrowth, accuracy: pixel)
        let beforeJump = clip.bounds.minY
        try DesktopAccessibilityDriver.press("chat-jump-latest", in: hosting)
        XCTAssertEqual(clip.bounds.minY, beforeJump, accuracy: pixel, "The actual Jump has queued its native move for the next main turn")
        let readerOrigin = max(0, beforeJump - clip.bounds.height / 2)
        XCTAssertGreaterThan(abs(readerOrigin - beforeJump), 44)
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: readerOrigin))
        scroll.reflectScrolledClipView(clip)
        try record("reader-input-before-owned-end-can-run")
        for _ in 0 ..< 3 {
            try await Task.sleep(for: .milliseconds(20))
            XCTAssertEqual(clip.bounds.minY, readerOrigin, accuracy: pixel, "A queued end move must yield to the actual later reader input")
            XCTAssertGreaterThan(gap(scroll), 44)
        }
        try await wait("queued-end-cancelled-reader-position-retained") {
            abs(clip.bounds.minY - readerOrigin) <= pixel && gap(scroll) > 44 && jumpPresent()
        }
        XCTAssertEqual(live.value, 0, "Native clip input must not synthesize live-scroll notifications")
        try DesktopAccessibilityDriver.press("chat-jump-latest", in: hosting)
        try await wait("next-actual-jump-reaches-native-end") { atEnd(scroll) }
        XCTAssertEqual(live.value, 0)
    }
}
