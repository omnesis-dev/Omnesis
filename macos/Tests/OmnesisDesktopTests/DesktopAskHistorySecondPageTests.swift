// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

private final class SecondHistoryPageProtocol: URLProtocol, @unchecked Sendable {
    struct Snapshot {
        let cursors: [String]
        let refused: Int
    }

    private static let lock = NSLock()
    private static var pending: [String: SecondHistoryPageProtocol] = [:]
    private static var cursors: [String] = []
    private static var refused = 0

    static func reset() {
        lock.withLock {
            pending.removeAll()
            cursors.removeAll()
            refused = 0
        }
    }

    static func snapshot() -> Snapshot {
        lock.withLock { Snapshot(cursors: cursors, refused: refused) }
    }

    static func take(_ cursor: String) -> SecondHistoryPageProtocol? {
        lock.withLock { pending.removeValue(forKey: cursor) }
    }

    override class func canInit(with _: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        let query = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems }
        let cursor = query?.first { $0.name == "cursor" }?.value
        guard request.url?.host == "localhost", request.httpMethod == "GET",
              request.url?.path == "/agent/conversations/history-second-page-fixture/messages",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token",
              let cursor, ["older-one", "older-two"].contains(cursor) else {
            Self.lock.withLock { Self.refused += 1 }
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let accepted = Self.lock.withLock {
            Self.cursors.append(cursor)
            guard Self.pending[cursor] == nil else { return false }
            Self.pending[cursor] = self
            return true
        }
        if !accepted { client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse)) }
    }

    override func stopLoading() {
        Self.lock.withLock {
            for cursor in ["older-one", "older-two"] where Self.pending[cursor] === self {
                Self.pending.removeValue(forKey: cursor)
            }
        }
    }

    func complete(_ messages: [[String: Any]], nextCursor: String?, messageCount: Int) throws {
        let response = try XCTUnwrap(try HTTPURLResponse(
            url: XCTUnwrap(request.url), statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        ))
        let data = try JSONSerialization.data(withJSONObject: [
            "messages": messages,
            "messagePageInfo": ["hasMore": nextCursor != nil, "limit": 24, "nextCursor": nextCursor as Any? ?? NSNull()],
            "messageCount": messageCount, "messagesAreVisible": true,
        ])
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class DesktopAskHistorySecondPageTests: XCTestCase {
    func testReturningToTheActualHistoryHeaderAutomaticallyRequestsTheNextHTTPPage() async throws {
        SecondHistoryPageProtocol.reset()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SecondHistoryPageProtocol.self]
        let session = URLSession(configuration: configuration)
        defer {
            session.invalidateAndCancel()
            SecondHistoryPageProtocol.reset()
        }
        let chat = DesktopChat()
        try chat.engine.attachHosted(client: AgentClient(
            baseURL: XCTUnwrap(URL(string: "http://localhost")), token: "fixture-token", session: session
        ))
        let paragraph = "This fictional planning answer describes an invented draft, its review, and the next step. Its words wrap across several lines. "
        var messages: [ChatMessage] = []
        for index in 0 ..< 18 {
            messages.append(.user(parts: [.text("Current second-page question \(index)")]))
            messages.append(.assistant(parts: [.text("Current fictional answer \(index). \(paragraph)")]))
        }
        await chat.engine.applyHostedSession(CreateSessionResponse(
            sessionId: "history-second-page-fixture", model: "fictional-scripted", backend: "fixture",
            title: "Fictional paged history", busy: true, messages: messages,
            messagePageInfo: PageInfo(hasMore: true, limit: 36, nextCursor: "older-one"), messagesAreVisible: true
        ))
        let initialTurns = chat.engine.turns
        XCTAssertEqual(initialTurns.count, 36)
        let hosting = NSHostingView(rootView: DesktopAskView(initialChat: chat).environment(DesktopStore.preview()))
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer {
            chat.detach()
            window.contentView = nil
            window.close()
        }
        var stage = "initial overflow"
        var facts: [[String: Any]] = []
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        defer {
            let request = SecondHistoryPageProtocol.snapshot()
            facts.append(["stage": stage, "turnCount": chat.engine.turns.count, "requests": request.cursors, "refused": request.refused])
            try? FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            if let data = try? JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys]) {
                try? data.write(to: output.appendingPathComponent("chat-history-second-page.txt"))
            }
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        func scrollViews(_ view: NSView) -> [NSScrollView] {
            (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrollViews)
        }
        func wait(_ name: String, _ condition: () throws -> Bool) async throws {
            stage = name
            let deadline = ContinuousClock.now + .seconds(15)
            while ContinuousClock.now < deadline {
                if try condition(), ContinuousClock.now < deadline,
                   try condition(), ContinuousClock.now < deadline { return }
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTFail("The actual history header must reach: " + name)
            throw URLError(.timedOut)
        }
        try await wait("initial overflow") {
            hosting.layoutSubtreeIfNeeded()
            return scrollViews(hosting).contains { ($0.documentView?.bounds.height ?? 0) > $0.contentView.bounds.height * 3 }
        }
        let pixel = 1 / window.backingScaleFactor
        let ax = try DesktopAccessibilityDriver.element("chat-transcript", in: hosting).accessibilityFrame()
        let matches = scrollViews(hosting).filter {
            let frame = window.convertToScreen($0.convert($0.bounds, to: nil))
            return $0.window === window && abs(frame.minX - ax.minX) <= pixel && abs(frame.minY - ax.minY) <= pixel &&
                abs(frame.width - ax.width) <= pixel && abs(frame.height - ax.height) <= pixel
        }
        XCTAssertEqual(matches.count, 1)
        let scroll = try XCTUnwrap(matches.first)
        let clip = scroll.contentView
        func document() throws -> NSView {
            try XCTUnwrap(scroll.documentView)
        }
        func headDistance() throws -> CGFloat {
            let document = try document()
            return document.isFlipped ? clip.bounds.minY - document.bounds.minY : document.bounds.maxY - clip.bounds.maxY
        }
        func endGap() throws -> CGFloat {
            let document = try document()
            return document.isFlipped ? document.bounds.maxY - clip.bounds.maxY : clip.bounds.minY - document.bounds.minY
        }
        func moveFromHead(_ distance: CGFloat) throws {
            let document = try document()
            let minimum = document.bounds.minY
            let maximum = max(minimum, document.bounds.maxY - clip.bounds.height)
            let requested = document.isFlipped ? minimum + distance : maximum - distance
            clip.scroll(to: NSPoint(x: clip.bounds.minX, y: min(maximum, max(minimum, requested))))
            scroll.reflectScrolledClipView(clip)
        }
        func header() throws -> DesktopAccessibilityDriver.Element? {
            try DesktopAccessibilityDriver.elements(in: hosting).first { $0.accessibilityLabel() == "Loading earlier messages" }
        }
        func record(_ name: String) throws {
            let snapshot = SecondHistoryPageProtocol.snapshot()
            try facts.append([
                "stage": name, "turnCount": chat.engine.turns.count, "requests": snapshot.cursors,
                "refused": snapshot.refused, "headDistance": headDistance(), "nativeEndGap": endGap(),
                "nativeOriginY": clip.bounds.minY, "nativeDocumentHeight": document().bounds.height,
            ])
        }
        try await wait("initial native end") { try endGap() <= 44 }
        let initialHeight = try document().bounds.height
        try moveFromHead(0)
        var firstRequest: SecondHistoryPageProtocol?
        try await wait("first HTTP page requested by the actual header") {
            if firstRequest == nil { firstRequest = SecondHistoryPageProtocol.take("older-one") }
            return firstRequest != nil
        }
        XCTAssertEqual(SecondHistoryPageProtocol.snapshot().cursors, ["older-one"])
        let firstHeader = try XCTUnwrap(header())
        let viewport = window.convertToScreen(scroll.convert(scroll.bounds, to: nil))
        XCTAssertTrue(firstHeader.accessibilityFrame().intersects(viewport), "The first request is admitted at the real visible header")
        XCTAssertGreaterThan(firstHeader.accessibilityFrame().height, 0)
        XCTAssertLessThan(firstHeader.accessibilityFrame().height, clip.bounds.height)
        try moveFromHead(clip.bounds.height * 1.5)
        try await wait("reader moves away while page one is pending") {
            let jump = try? DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting)
            return try jump != nil && headDistance() >= clip.bounds.height && endGap() > 44
        }
        try record("first-page-pending-reader-away")
        func olderMessages(_ prefix: String, multipartFirstAnswer: Bool = false) -> [[String: Any]] {
            (0 ..< 12).flatMap { index -> [[String: Any]] in
                var parts = [["kind": "text", "text": "\(prefix) fictional answer \(index). \(paragraph)"]]
                if multipartFirstAnswer, index == 0 {
                    parts.append(["kind": "thinking", "text": "The fictional draft has two independent observations."])
                    parts.append(["kind": "text", "text": "The second fictional observation adds another readable part. \(paragraph)"])
                }
                return [
                    ["role": "user", "parts": [["kind": "text", "text": "\(prefix) fictional question \(index)"]]],
                    ["role": "assistant", "parts": parts],
                ]
            }
        }
        try XCTUnwrap(firstRequest).complete(olderMessages("First older"), nextCursor: "older-two", messageCount: 84)
        try await wait("first page retains its next cursor") {
            chat.engine.turns.count == 60 && chat.engine.hasOlderMessages
        }
        try await wait("first page grew the actual native document") { try document().bounds.height > initialHeight }
        let firstPageTurns = chat.engine.turns
        XCTAssertEqual(Array(firstPageTurns.suffix(initialTurns.count)), initialTurns)
        // Keep the actual header outside the viewport across several UI/HTTP scheduling turns.
        // A still-mounted eager header must not drain the remaining history in the background.
        stage = "page two waits while the actual header is outside the viewport"
        for _ in 0 ..< 15 {
            hosting.layoutSubtreeIfNeeded()
            let currentHeader = try header()
            XCTAssertGreaterThanOrEqual(try headDistance(), clip.bounds.height)
            if let currentHeader, currentHeader.accessibilityFrame().height > 0 {
                XCTAssertFalse(currentHeader.accessibilityFrame().intersects(viewport))
            }
            XCTAssertEqual(SecondHistoryPageProtocol.snapshot().cursors, ["older-one"])
            try await Task.sleep(for: .milliseconds(20))
        }
        try record("first-page-complete-header-outside-viewport")
        try moveFromHead(0)
        var secondRequest: SecondHistoryPageProtocol?
        try await wait("returning to the real header requests the second HTTP page") {
            if secondRequest == nil { secondRequest = SecondHistoryPageProtocol.take("older-two") }
            return secondRequest != nil
        }
        XCTAssertEqual(SecondHistoryPageProtocol.snapshot().cursors, ["older-one", "older-two"])
        let secondHeader = try XCTUnwrap(header())
        XCTAssertLessThanOrEqual(try headDistance(), pixel)
        XCTAssertTrue(secondHeader.accessibilityFrame().intersects(viewport))
        try record("second-page-pending-at-real-header")
        try moveFromHead(clip.bounds.height * 1.5)
        try await wait("reader moves away while page two is pending") {
            let jump = try? DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting)
            return try jump != nil && headDistance() >= clip.bounds.height && endGap() > 44
        }
        try await Task.sleep(for: .milliseconds(100))
        func firstPageQuestion(_ element: DesktopAccessibilityDriver.Element) -> String? {
            [element.accessibilityLabel(), element.accessibilityTextValue()].compactMap { $0 }
                .first { $0.hasPrefix("First older fictional question ") }
        }
        func questionFrame(_ label: String) throws -> CGRect? {
            try DesktopAccessibilityDriver.elements(in: hosting).first {
                firstPageQuestion($0) == label && $0.accessibilityFrame().intersects(viewport)
            }?.accessibilityFrame()
        }
        let landmarks = try DesktopAccessibilityDriver.elements(in: hosting).compactMap { element -> (String, CGRect)? in
            guard let label = firstPageQuestion(element) else { return nil }
            let frame = element.accessibilityFrame()
            guard frame.height > 0, frame.minY > viewport.minY + 20, frame.maxY < viewport.maxY - 20 else { return nil }
            return (label, frame)
        }.sorted { abs($0.1.midY - viewport.midY) < abs($1.1.midY - viewport.midY) }
        let landmark = try XCTUnwrap(landmarks.first, "An actual first-page question must be fully visible before the second prepend")
        let landmarkTurns = firstPageTurns.filter { turn in
            if case .user(_, let text) = turn { return text == landmark.0 }
            return false
        }
        XCTAssertEqual(landmarkTurns.count, 1, "The visible fictional question identifies exactly one retained turn")
        let landmarkTurn = try XCTUnwrap(landmarkTurns.first)
        let beforeSecondPage = try XCTUnwrap(questionFrame(landmark.0))
        let beforeSecondPageGap = try endGap()
        let firstPageHeight = try document().bounds.height
        try record("second-page-pending-reader-at-retained-first-page-question")
        try XCTUnwrap(secondRequest).complete(olderMessages("Second older", multipartFirstAnswer: true), nextCursor: nil, messageCount: 84)
        try await wait("second page exhausts history and removes the actual header") {
            let exhaustedHeader = try header() == nil
            return chat.engine.turns.count == 84 && !chat.engine.hasOlderMessages && exhaustedHeader
        }
        try await wait("multipart second page grew the actual native document") { try document().bounds.height > firstPageHeight }
        var previousRestorationY: CGFloat?
        var previousRestorationGap: CGFloat?
        try await wait("multipart second prepend restores the actual reader viewport") {
            let restoredFrame = try questionFrame(landmark.0)
            let restoredGap = try endGap()
            if restoredFrame?.minY != previousRestorationY || restoredGap != previousRestorationGap {
                facts.append([
                    "stage": "multipart viewport readiness", "beforeY": beforeSecondPage.minY,
                    "afterY": restoredFrame?.minY as Any? ?? NSNull(),
                    "expectedNativeGap": beforeSecondPageGap, "nativeGap": restoredGap,
                    "nativeOriginY": clip.bounds.minY,
                ])
                previousRestorationY = restoredFrame?.minY
                previousRestorationGap = restoredGap
            }
            guard let restoredFrame else { return false }
            return abs(restoredFrame.minY - beforeSecondPage.minY) <= pixel && abs(restoredGap - beforeSecondPageGap) <= pixel
        }
        stage = "multipart second prepend retains the same first-page question at the same pixel"
        for _ in 0 ..< 3 {
            let after = try questionFrame(landmark.0)
            try facts.append([
                "stage": stage, "beforeY": beforeSecondPage.minY,
                "afterY": after?.minY as Any? ?? NSNull(),
                "nativeOriginY": clip.bounds.minY, "nativeGap": endGap(),
                "turnCount": chat.engine.turns.count,
            ])
            XCTAssertNotNil(after, "The same first-page question must remain visible after the multipart second page")
            if let after {
                XCTAssertEqual(
                    after.minY,
                    beforeSecondPage.minY,
                    accuracy: pixel,
                    "Every new text part must settle before restoring the reader's message position"
                )
            }
            XCTAssertEqual(chat.engine.turns.first { $0.id == landmarkTurn.id }, landmarkTurn)
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(Set(chat.engine.turns.map(\.id)).count, 84)
        XCTAssertEqual(
            Array(chat.engine.turns.suffix(firstPageTurns.count)),
            firstPageTurns,
            "Every previously loaded turn keeps its identity and content"
        )
        let secondQuestions = chat.engine.turns.prefix(24).compactMap { turn -> String? in
            if case .user(_, let text) = turn { return text }
            return nil
        }
        XCTAssertEqual(secondQuestions, (0 ..< 12).map { "Second older fictional question \($0)" })
        let multipart = try XCTUnwrap(chat.engine.turns.prefix(24).compactMap { turn -> AgentAssistantTurn? in
            if case .assistant(let answer) = turn { return answer }
            return nil
        }.first)
        XCTAssertEqual(multipart.parts.compactMap { part -> String? in
            if case .text(let text) = part { return text }
            return nil
        }, ["Second older fictional answer 0. \(paragraph)", "The second fictional observation adds another readable part. \(paragraph)"])
        // Stored history omits transient thinking while retaining both prose parts.
        XCTAssertFalse(multipart.parts.contains { if case .thinking = $0 { return true }
            return false
        })
        XCTAssertEqual(SecondHistoryPageProtocol.snapshot().cursors, ["older-one", "older-two"])
        XCTAssertEqual(SecondHistoryPageProtocol.snapshot().refused, 0)
        try record("all-84-turns-retained-and-header-exhausted")
        stage = "complete"
    }
}
