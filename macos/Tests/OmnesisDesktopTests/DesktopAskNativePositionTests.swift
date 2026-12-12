// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

private final class AskNativeLiveCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func record() {
        lock.withLock { count += 1 }
    }

    var value: Int {
        lock.withLock { count }
    }
}

/// Exercises the real native clip-position producer, not physical keyboard or VoiceOver dispatch.
@MainActor
final class DesktopAskNativePositionTests: XCTestCase {
    func testNativeClipPositionWithoutWheelStopsFollowingAndStreamGrowthKeepsTheEarlierViewport() async throws {
        let chat = DesktopChat()
        let paragraph = "This fictional note describes a draft, its review, and the next planning step. Its text wraps across several lines in the transcript."
        var messages: [ChatMessage] = []
        for index in 0 ..< 15 {
            messages.append(.user(parts: [.text("Fictional question \(index)")]))
            messages.append(.assistant(parts: [.text("Fictional planning note \(index). \(paragraph)")]))
        }
        await chat.engine.applyHostedSession(CreateSessionResponse(
            sessionId: "native-position-fixture", model: "fictional-scripted", backend: "fixture", title: "Fictional planning",
            messages: messages
        ))
        await chat.engine.receiveHostedEvent(.messageStart(sessionId: "native-position-fixture", messageId: "fixture-live"))
        await chat.engine.receiveHostedEvent(.textDelta(sessionId: "native-position-fixture", messageId: "fixture-live", delta: paragraph))
        let hosting = NSHostingView(rootView: DesktopAskView(initialChat: chat).environment(DesktopStore.preview()))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 860, height: 600),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { chat.detach()
            window.close()
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        func scrollViews(_ view: NSView) -> [NSScrollView] {
            (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap { scrollViews($0) }
        }
        var scroll: NSScrollView?
        var facts: [[String: Any]] = []
        let live = AskNativeLiveCounter()
        func jumpPresent() throws -> Bool {
            try DesktopAccessibilityDriver.elements(in: hosting).contains { $0.accessibilityIdentifier() == "chat-jump-latest" }
        }
        func gap(_ target: NSScrollView) -> CGFloat {
            guard let document = target.documentView else { return .infinity }
            return document.isFlipped ? document.bounds.maxY - target.contentView.bounds.maxY : target.contentView.bounds.minY - document
                .bounds.minY
        }
        func atEnd(_ target: NSScrollView) throws -> Bool {
            // Accessibility can update row layout, so measure the physical end after the lookup.
            let jump = try jumpPresent()
            return gap(target) <= 44 && !jump
        }
        func record(_ stage: String) throws {
            let jump = try jumpPresent()
            facts.append([
                "stage": stage, "nativeEndGap": scroll.map(gap) as Any? ?? NSNull(),
                "nativeOriginY": scroll?.contentView.bounds.minY as Any? ?? NSNull(),
                "documentHeight": scroll?.documentView?.bounds.height as Any? ?? NSNull(),
                "jumpPresent": jump, "liveNotificationCount": live.value,
            ])
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys]).write(
                to: output.appendingPathComponent("chat-native-clip-position.txt")
            )
        }
        func wait(_ stage: String, _ predicate: () throws -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(15)
            var reached = false
            // A layout read can invalidate the next sample; retry within the same deadline.
            while ContinuousClock.now < deadline {
                if try predicate(), try predicate() { reached = true
                    break
                }
                try await Task.sleep(for: .milliseconds(20))
            }
            reached = reached && ContinuousClock.now < deadline
            try record(stage)
            XCTAssertTrue(reached, "The actual native viewport must reach: " + stage)
            if !reached { throw NSError(domain: "NativePositionFixture", code: 1) }
        }
        hosting.layoutSubtreeIfNeeded()
        try await wait("initial-overflow") {
            scrollViews(hosting).contains { ($0.documentView?.bounds.height ?? 0) > $0.contentView.bounds.height + 40 }
        }
        let transcript = try DesktopAccessibilityDriver.element("chat-transcript", in: hosting)
        let pixel = 1 / window.backingScaleFactor
        let matches = scrollViews(hosting).filter { candidate in
            let ax = transcript.accessibilityFrame()
            let frame = window.convertToScreen(candidate.convert(candidate.bounds, to: nil))
            return candidate.window === window && abs(frame.minX - ax.minX) <= pixel && abs(frame.minY - ax.minY) <= pixel &&
                abs(frame.width - ax.width) <= pixel && abs(frame.height - ax.height) <= pixel
        }
        XCTAssertEqual(matches.count, 1, "The owned AX transcript must map to exactly one native scroll view")
        let target = try XCTUnwrap(matches.first)
        scroll = target
        let tokens = [
            NSScrollView.willStartLiveScrollNotification,
            NSScrollView.didLiveScrollNotification,
            NSScrollView.didEndLiveScrollNotification,
        ].map { name in
            NotificationCenter.default.addObserver(forName: name, object: target, queue: .main) { _ in live.record() }
        }
        defer { tokens.forEach { NotificationCenter.default.removeObserver($0) } }
        try await wait("native-end-before-clip-scroll") { try atEnd(target) }
        let originBeforeScroll = target.contentView.bounds.minY
        let document = try XCTUnwrap(target.documentView)
        let clip = target.contentView
        let distance = clip.bounds.height / 2
        let minimumY = document.bounds.minY
        let maximumY = max(minimumY, document.bounds.maxY - clip.bounds.height)
        let earlierY = min(maximumY, max(minimumY, originBeforeScroll + (document.isFlipped ? -distance : distance)))
        XCTAssertGreaterThan(abs(earlierY - originBeforeScroll), 44, "The real document must have room to move away from its latest text")
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: earlierY))
        target.reflectScrolledClipView(clip)
        try await wait("native-clip-scroll-stops-following") {
            let jump = try jumpPresent()
            return abs(target.contentView.bounds.minY - originBeforeScroll) > 44 && gap(target) > 44 && jump
        }
        XCTAssertEqual(live.value, 0, "This is the non-wheel producer; do not fake live-scroll notifications")
        let originBeforeGrowth = target.contentView.bounds.minY
        let heightBeforeGrowth = try XCTUnwrap(target.documentView).bounds.height
        await chat.engine.receiveHostedEvent(.textDelta(
            sessionId: "native-position-fixture", messageId: "fixture-live",
            delta: String(repeating: " More fictional planning details arrive in the newest answer below the earlier note. ", count: 24)
        ))
        try await wait("real-document-grew-below-earlier-viewport") {
            (target.documentView?.bounds.height ?? 0) > heightBeforeGrowth
        }
        for _ in 0 ..< 3 {
            try await Task.sleep(for: .milliseconds(20))
            let jump = try jumpPresent()
            XCTAssertEqual(
                target.contentView.bounds.minY,
                originBeforeGrowth,
                accuracy: pixel,
                "Tail growth must not pull the reader back to the newest answer"
            )
            XCTAssertGreaterThan(gap(target), 44)
            XCTAssertTrue(jump)
        }
        try record("earlier-position-retained-through-stream-growth")
        XCTAssertEqual(live.value, 0)
        try DesktopAccessibilityDriver.press("chat-jump-latest", in: hosting)
        try await wait("actual-jump-returns-to-native-end") { try atEnd(target) }
    }
}
