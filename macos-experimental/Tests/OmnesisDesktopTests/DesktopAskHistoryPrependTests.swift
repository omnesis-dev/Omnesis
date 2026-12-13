// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

private final class HistoryPrependProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var pending: HistoryPrependProtocol?

    static func take() -> HistoryPrependProtocol? {
        lock.withLock {
            defer { pending = nil }
            return pending
        }
    }

    override class func canInit(with _: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        let query = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems }
        guard request.url?.host == "localhost", request.httpMethod == "GET",
              request.url?.path == "/agent/conversations/history-prepend-fixture/messages",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token",
              query?.contains(URLQueryItem(name: "cursor", value: "older-page")) == true else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        Self.lock.withLock { Self.pending = self }
    }

    override func stopLoading() {
        Self.lock.withLock { if Self.pending === self { Self.pending = nil } }
    }

    func complete(_ data: Data) throws {
        let response = try XCTUnwrap(try HTTPURLResponse(
            url: XCTUnwrap(request.url), statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        ))
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class DesktopAskHistoryPrependTests: XCTestCase {
    func testOlderHTTPPageKeepsTheSameEarlierMessageAtTheSameViewportPosition() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [HistoryPrependProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let chat = DesktopChat()
        try chat.engine.attachHosted(client: AgentClient(
            baseURL: XCTUnwrap(URL(string: "http://localhost")), token: "fixture-token", session: session
        ))
        let paragraph = "This fictional planning answer describes an invented draft, its review, and the next step. Its words wrap across several lines. "
        var messages: [ChatMessage] = []
        for index in 0 ..< 18 {
            messages.append(.user(parts: [.text("Current reader question \(index)")]))
            messages.append(.assistant(parts: [.text("Current fictional answer \(index). \(paragraph)")]))
        }
        await chat.engine.applyHostedSession(CreateSessionResponse(
            sessionId: "history-prepend-fixture", model: "fictional-scripted", backend: "fixture",
            title: "Fictional history", busy: true, messages: messages,
            messagePageInfo: PageInfo(hasMore: true, limit: 36, nextCursor: "older-page"), messagesAreVisible: true
        ))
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
        var readiness: [[String: Any]] = []
        func recordReadiness(_ value: [String: Any]) {
            if let previous = readiness.last, NSDictionary(dictionary: previous).isEqual(to: value) { return }
            if readiness.count < 128 { readiness.append(value) } else { readiness[127] = value }
        }
        defer {
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
                try JSONSerialization.data(withJSONObject: readiness, options: [.sortedKeys])
                    .write(to: output.appendingPathComponent("chat-history-prepend-readiness.txt"))
            } catch { XCTFail("The actual history presentation readiness evidence could not be retained") }
        }
        func wait(_ stage: String, _ condition: () throws -> Bool) async throws {
            let started = ContinuousClock.now
            let deadline = started + .seconds(15)
            while ContinuousClock.now < deadline {
                if try condition(), ContinuousClock.now < deadline,
                   try condition(), ContinuousClock.now < deadline { return }
                try await Task.sleep(for: .milliseconds(20))
            }
            let elapsed = started.duration(to: .now).components
            recordReadiness([
                "stage": "wait timeout", "wait": stage,
                "elapsedSeconds": Double(elapsed.seconds) + Double(elapsed.attoseconds) / 1e18,
            ])
            XCTFail("The real history prepend must reach: " + stage)
            throw URLError(.timedOut)
        }
        func renderedAnswers(_ prefix: String, count: Int, in elements: [DesktopAccessibilityDriver.Element]) -> Int {
            let text = elements.flatMap { [$0.accessibilityLabel(), $0.accessibilityTextValue()].compactMap { $0 } }
            return (0 ..< count).filter { index in text.contains { $0.contains("\(prefix) \(index).") } }.count
        }
        try await wait("initial overflow") {
            hosting.layoutSubtreeIfNeeded()
            return scrollViews(hosting).contains { ($0.documentView?.bounds.height ?? 0) > $0.contentView.bounds.height + 44 }
        }
        let ax = try DesktopAccessibilityDriver.element("chat-transcript", in: hosting).accessibilityFrame()
        let matches = scrollViews(hosting).filter {
            let frame = window.convertToScreen($0.convert($0.bounds, to: nil))
            return $0.window === window && abs(frame.minX - ax.minX) <= pixel && abs(frame.minY - ax.minY) <= pixel &&
                abs(frame.width - ax.width) <= pixel && abs(frame.height - ax.height) <= pixel
        }
        XCTAssertEqual(matches.count, 1)
        let scroll = try XCTUnwrap(matches.first)
        let clip = scroll.contentView
        func gap() -> CGFloat {
            guard let document = scroll.documentView else { return .infinity }
            return document.isFlipped ? document.bounds.maxY - clip.bounds.maxY : clip.bounds.minY - document.bounds.minY
        }
        try await wait("all initial answers actually rendered") {
            let elements = try DesktopAccessibilityDriver.elements(in: hosting)
            let count = renderedAnswers("Current fictional answer", count: 18, in: elements)
            recordReadiness(["stage": "initial answer presentation", "renderedAnswers": count, "expectedAnswers": 18])
            return count == 18
        }
        try await wait("initial native end") { gap() <= 44 }
        let initialHeight = try XCTUnwrap(scroll.documentView).bounds.height
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: 0))
        scroll.reflectScrolledClipView(clip)
        var request: HistoryPrependProtocol?
        try await wait("actual top-page loader requested older HTTP page") {
            if request == nil { request = HistoryPrependProtocol.take() }
            return request != nil
        }
        // The person keeps reading elsewhere while the real top-page request is still held.
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: clip.bounds.height))
        scroll.reflectScrolledClipView(clip)
        try await wait("reader is earlier") {
            gap() > 44 && (try? DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting)) != nil
        }
        try await Task.sleep(for: .milliseconds(100))
        let viewport = window.convertToScreen(scroll.convert(scroll.bounds, to: nil))
        func questionText(_ element: DesktopAccessibilityDriver.Element) -> String? {
            [element.accessibilityLabel(), element.accessibilityTextValue()].compactMap { $0 }
                .first { $0.hasPrefix("Current reader question ") }
        }
        func questionFrame(_ label: String, in elements: [DesktopAccessibilityDriver.Element]) -> CGRect? {
            elements.first {
                questionText($0) == label && $0.accessibilityFrame().intersects(viewport)
            }?.accessibilityFrame()
        }
        func questionFrame(_ label: String) throws -> CGRect? {
            try questionFrame(label, in: DesktopAccessibilityDriver.elements(in: hosting))
        }
        let landmarks = try DesktopAccessibilityDriver.elements(in: hosting).compactMap { element -> (String, CGRect)? in
            guard let label = questionText(element) else { return nil }
            let frame = element.accessibilityFrame()
            guard frame.height > 0, frame.minY > viewport.minY + 20, frame.maxY < viewport.maxY - 20 else { return nil }
            return (label, frame)
        }.sorted { abs($0.1.midY - viewport.midY) < abs($1.1.midY - viewport.midY) }
        let landmark = try XCTUnwrap(landmarks.first, "An actual current message must be fully visible before the prepend")
        let before = try XCTUnwrap(questionFrame(landmark.0))
        let beforeGap = gap()
        let oldCount = chat.engine.turns.count
        var older: [[String: Any]] = []
        for index in 0 ..< 12 {
            older.append(["role": "user", "parts": [["kind": "text", "text": "Older fictional question \(index)"]]])
            older.append(["role": "assistant", "parts": [["kind": "text", "text": "Older fictional answer \(index). \(paragraph)"]]])
        }
        try XCTUnwrap(request).complete(JSONSerialization.data(withJSONObject: [
            "messages": older, "messagePageInfo": ["hasMore": false, "limit": 24, "nextCursor": NSNull()],
            "messageCount": 60, "messagesAreVisible": true,
        ]))
        try await wait("real older turns prepended") { chat.engine.turns.count == oldCount + 24 && !chat.engine.hasOlderMessages }
        try await wait("native document grew") { (scroll.documentView?.bounds.height ?? 0) > initialHeight }
        try await wait("older answers rendered and the actual reader viewport restored") {
            // Read the real AX presentation before sampling the native viewport it can lay out.
            let elements = try DesktopAccessibilityDriver.elements(in: hosting)
            let count = renderedAnswers("Older fictional answer", count: 12, in: elements)
            let after = questionFrame(landmark.0, in: elements)
            let actualGap = gap()
            recordReadiness([
                "stage": "older answer presentation and viewport", "renderedAnswers": count, "expectedAnswers": 12,
                "beforeY": before.minY, "afterY": after?.minY as Any? ?? NSNull(),
                "expectedNativeGap": beforeGap, "nativeGap": actualGap,
                "nativeOriginY": clip.bounds.minY, "turnCount": chat.engine.turns.count,
                "hasOlderMessages": chat.engine.hasOlderMessages,
            ])
            return count == 12 && after.map { abs($0.minY - before.minY) <= pixel } == true && abs(actualGap - beforeGap) <= pixel
        }
        var observations: [[String: Any]] = []
        for _ in 0 ..< 3 {
            let after = try questionFrame(landmark.0)
            observations.append([
                "message": landmark.0,
                "beforeY": before.minY,
                "afterY": after?.minY as Any? ?? NSNull(),
                "nativeOriginY": clip.bounds.minY,
                "nativeGap": gap(),
                "turnCount": chat.engine.turns.count,
            ])
            XCTAssertNotNil(after, "The same message must remain visible after prepending older history")
            if let after {
                XCTAssertEqual(after.minY, before.minY, accuracy: pixel, "Prepending history must preserve the reader's message position")
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: observations, options: [.sortedKeys])
            .write(to: output.appendingPathComponent("chat-history-prepend-reader-position.txt"))
    }
}
