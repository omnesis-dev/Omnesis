// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

private final class AskModelFixtureProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var available = false, status = 200, postCount = 0, getCount = 0
    static var modelAvailable: Bool {
        get { lock.withLock { available } } set { lock.withLock { available = newValue } }
    }

    static var modelStatus: Int {
        get { lock.withLock { status } } set { lock.withLock { status = newValue } }
    }

    static var posts: Int {
        get { lock.withLock { postCount } } set { lock.withLock { postCount = newValue } }
    }

    static var modelGets: Int {
        lock.withLock { getCount }
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard request.url?.host == "localhost", request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-token" else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        if request.httpMethod == "POST" { Self.lock.withLock { Self.postCount += 1 } }
        guard request.url?.path == "/agent/model" || request.url?.path == "/admin/models" else {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        }
        Self.lock.withLock { Self.getCount += 1 }
        let available = Self.modelAvailable
        let display: [String: Any] = [
            "providerId": "fixture",
            "providerLabel": "Scripted provider",
            "modelName": available ? "Fictional model" : "",
            "available": available,
            "configured": available,
        ]
        let object: [String: Any] = request.url?.path == "/agent/model" ? display : [
            "assignmentDisplays": ["agent": display], "capabilities": [], "inference": [
                "backends": [:],
                "assignments": ["agent": ["kind": available ? "local" : "unresolved", "available": available]],
            ], "catalog": [], "installed": [],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { client?.urlProtocol(
            self,
            didFailWithError: URLError(.cannotParseResponse)
        )
        return
        }
        client?.urlProtocol(
            self,
            didReceive: HTTPURLResponse(
                url: request.url!,
                statusCode: Self.modelStatus,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!,
            cacheStoragePolicy: .notAllowed
        )
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class AskViewportFrameChanges: @unchecked Sendable {
    private let lock = NSLock()
    private var heights: [CGFloat] = []
    func reset(_ height: CGFloat) {
        lock.withLock { heights = [height] }
    }

    func record(_ height: CGFloat) {
        lock.withLock { if heights.last != height { heights.append(height) } }
    }

    var observedHeights: [CGFloat] {
        lock.withLock { heights }
    }
}

private final class DesktopChatScrollObservationCapture: @unchecked Sendable {
    private let lock = NSLock()
    private var observations: [DesktopChatScrollObservation] = []
    private var dropped = 0
    private var liveCounts: [String: Int] = [:]
    private var liveClipped = false
    func observeLiveScroll(_ phase: String) {
        lock.withLock {
            let old = liveCounts[phase, default: 0]
            if old < 4096 { liveCounts[phase] = old + 1 } else { liveClipped = true }
        }
    }

    func observe(_ value: DesktopChatScrollObservation) {
        lock.withLock {
            if observations.count < 4096 { observations.append(value) } else { dropped += 1 }
        }
    }

    var value: (observations: [DesktopChatScrollObservation], dropped: Int, liveCounts: [String: Int], liveClipped: Bool) {
        lock.withLock { (observations, dropped, liveCounts, liveClipped) }
    }
}

@MainActor
final class DesktopAskStateTests: XCTestCase {
    /// How long a state wait may take before it fails. Every wait returns as soon as its state holds, so this only
    /// bounds a failure; it is generous because hosted Intel runners lay out several times slower.
    private static let stateDeadline: Duration = .seconds(15)

    func testAFailedAnswerReadsPlainlyWhateverTheLibraryOrProviderSaid() {
        func shown(_ code: String?, _ message: String = "Fictional detail", status: Int? = nil) -> DesktopAnswerFailure {
            DesktopAnswerFailure(code: code, message: message, provider: status.map { AgentProviderFailureDetail(status: $0) })
        }
        XCTAssertEqual(shown("model_unavailable").message, "Your AI model can’t answer this conversation.")
        XCTAssertEqual(shown("model_unavailable").remedy, .model)
        XCTAssertEqual(
            shown("context_window_exceeded").message,
            "This conversation is too long for your AI model. Start a new conversation to continue."
        )
        XCTAssertEqual(shown("http_api_error").message, "Your AI model’s service didn’t answer. Try again, or choose another model.")
        XCTAssertNil(shown("http_api_error").remedy)
        for code in [nil, "", "invented_failure"] {
            XCTAssertEqual(shown(code).message, "Omnesis couldn’t finish this answer. Try asking again.")
        }
    }

    func testAServicesOwnRefusalSaysWhatPutsItRight() {
        func shown(_ status: Int) -> DesktopAnswerFailure {
            DesktopAnswerFailure(
                code: "http_api_error", message: "The service refused (HTTP \(status)).",
                provider: AgentProviderFailureDetail(status: status, code: "INVENTED", param: "model", requestId: "req-1")
            )
        }
        XCTAssertEqual(shown(401).remedy, .service)
        XCTAssertEqual(shown(401).message, shown(403).message)
        XCTAssertTrue(shown(402).message.contains("out of credit"))
        XCTAssertEqual(shown(404).remedy, .model)
        XCTAssertTrue(shown(429).message.contains("too many requests"))
        XCTAssertNil(shown(429).remedy)
        XCTAssertEqual(
            shown(404).details,
            "The service refused (HTTP 404). · http_api_error · HTTP 404 · INVENTED · param=model · request req-1"
        )
        // An answer read back from history has only its message.
        let past = DesktopAnswerFailure(code: nil, message: "The service refused (HTTP 402).", provider: nil)
        XCTAssertEqual(past.message, shown(402).message)
    }

    func testAUsedUpOrSignedOutAccountIsNamedWhateverStatusItCameWith() {
        func shown(_ code: String, status: Int? = nil, provider: String? = nil, type: String? = nil) -> DesktopAnswerFailure {
            DesktopAnswerFailure(
                code: code, message: "Fictional detail",
                provider: AgentProviderFailureDetail(status: status, type: type, code: provider)
            )
        }
        for spent in [shown("http_api_error", status: 429, provider: "insufficient_quota"),
                      shown("http_api_error", status: 429, type: "insufficient_quota")] {
            XCTAssertTrue(spent.message.contains("out of credit"), spent.message)
            XCTAssertEqual(spent.remedy, .service)
        }
        for code in ["anthropic_usage_limited", "codex_usage_limited", "claude_code_usage_limited"] {
            for status in [nil, 404, 429] {
                let limited = shown(code, status: status)
                XCTAssertEqual(
                    limited.message, "Your AI service has reached its usage limit. Try again later, or choose another model."
                )
                XCTAssertNil(limited.remedy)
            }
        }
        for code in ["codex_not_authenticated", "claude_code_not_authenticated"] {
            XCTAssertTrue(shown(code).message.contains("didn’t accept its key or sign-in"))
            XCTAssertEqual(shown(code).remedy, .service)
        }
        XCTAssertEqual(
            shown("http_request_error").message,
            "Omnesis couldn’t reach your AI model. Check your internet connection, or the computer it runs on, then ask again."
        )
    }

    func testAFailedAnswerShowsWhatHappenedAndWhatPutsItRight() async throws {
        let chat = DesktopChat()
        let failures = [
            DesktopAnswerFailure(code: "model_unavailable", message: "Fictional detail", provider: nil),
            DesktopAnswerFailure(
                code: "http_api_error", message: "The service refused.", provider: AgentProviderFailureDetail(status: 401)
            ),
            DesktopAnswerFailure(code: "http_request_timeout", message: "Fictional detail", provider: nil),
        ]
        try await DesktopSnapshotRenderer.render(
            VStack(spacing: 24) {
                ForEach(Array(failures.enumerated()), id: \.offset) { AskAnswerFailure(failure: $0.element, answerId: "answer-\($0.offset)") }
            }
            .padding(24)
            .environment(DesktopStore(startRuntime: false)).environment(chat).environment(chat.engine),
            name: "ask-answer-failures", size: CGSize(width: 760, height: 420)
        ) { view in
            for expected in ["Your AI model can’t answer this conversation.", "Choose a Model", "Open AI Settings", "took too long to answer"] {
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(expected, in: view), expected)
            }
        }
    }

    func testTranscriptPartsKeepTheirIdentityWhenEarlierActivityLeaves() {
        let full = AskAnswerView.ids(keys: [nil, "tool:call-a", nil, "tool:call-b", nil])
        let dismissed = AskAnswerView.ids(keys: [nil, nil, "tool:call-b", nil])
        XCTAssertEqual(full, ["part:1", "tool:call-a", "part:2", "tool:call-b", "part:3"])
        XCTAssertEqual(dismissed, ["part:1", "part:2", "tool:call-b", "part:3"])
        XCTAssertEqual(AskAnswerView.ids(keys: ["tool:same", "tool:same"]), ["tool:same", "tool:same#1"])
        XCTAssertEqual(AskAnswerView.ids(of: [.thinking("Planning"), .text("First")]), ["part:1", "part:2"])
    }

    func testLocalWheelTimingRejectsZeroAndUnrepresentableUptime() {
        for value in [0.0, -1, .nan, .infinity, Double(UInt64.max) / 1_000_000_000] {
            XCTAssertThrowsError(try DesktopScrollInput.EventTiming.nanoseconds(from: value))
        }
        let zero = DesktopScrollInput.EventTiming(
            creationUptime: 100, occurrenceUptime: 100, intendedNanoseconds: 0,
            rawNanoseconds: 0, convertedNanoseconds: 0, nativeSeconds: 0
        )
        XCTAssertThrowsError(try zero.validate(preDispatchUptime: 100))
    }

    func testLocalWheelTimingRejectsClockConversionMismatch() throws {
        let intended = try DesktopScrollInput.EventTiming.nanoseconds(from: 100)
        for (raw, converted, native) in [(intended + 1, intended, 100.0), (intended, intended + 1, 100.0), (intended, intended, 101.0)] {
            let timing = DesktopScrollInput.EventTiming(
                creationUptime: 100, occurrenceUptime: 100, intendedNanoseconds: intended,
                rawNanoseconds: raw, convertedNanoseconds: converted, nativeSeconds: native
            )
            XCTAssertThrowsError(try timing.validate(preDispatchUptime: 101))
        }
    }

    func testLocalWheelTimingRejectsNonAdvancingSequenceAndInvalidBracket() throws {
        let intended = try DesktopScrollInput.EventTiming.nanoseconds(from: 100)
        let timing = DesktopScrollInput.EventTiming(
            creationUptime: 99, occurrenceUptime: 100, intendedNanoseconds: intended,
            rawNanoseconds: intended, convertedNanoseconds: intended, nativeSeconds: 100
        )
        XCTAssertNoThrow(try timing.validate(preDispatchUptime: 101, previousSeconds: 99, previousNanoseconds: intended - 1))
        XCTAssertThrowsError(try timing.validate(preDispatchUptime: 101, previousSeconds: 100))
        XCTAssertThrowsError(try timing.validate(preDispatchUptime: 101, previousSeconds: 101))
        XCTAssertThrowsError(try timing.validate(preDispatchUptime: 101, previousNanoseconds: intended))
        XCTAssertThrowsError(try timing.validate(preDispatchUptime: 101, previousNanoseconds: intended + 1))
        XCTAssertThrowsError(try timing.validate(preDispatchUptime: 99))
        XCTAssertThrowsError(try timing.validate(preDispatchUptime: .nan))
        let reversed = DesktopScrollInput.EventTiming(
            creationUptime: 101, occurrenceUptime: 100, intendedNanoseconds: intended,
            rawNanoseconds: intended, convertedNanoseconds: intended, nativeSeconds: 100
        )
        XCTAssertThrowsError(try reversed.validate(preDispatchUptime: 102))
    }

    func testJumpVisibilityKeepsActualViewportStableThroughScrollAndResize() async throws {
        try await runJumpViewportScenario(instrumented: false)
    }

    func testJumpVisibilityWithConsumerObservationKeepsActualViewportStableThroughScrollAndResize() async throws {
        try await runJumpViewportScenario(instrumented: true)
    }

    func testNoWheelStreamGrowthPreservesTheNativeEndAcrossResizeAndLongTailReflow() async throws {
        try await runJumpViewportScenario(instrumented: true, naturalBottomOnly: true)
    }

    private func runJumpViewportScenario(instrumented: Bool, naturalBottomOnly: Bool = false) async throws {
        let variant = naturalBottomOnly ? "natural-bottom" : instrumented ? "instrumented" : "plain"
        let chat = DesktopChat()
        let paragraph = "This invented paragraph describes a draft, its review, and the next planning step. It contains enough text to exercise real wrapping and scrolling."
        var history: [ChatMessage] = []
        for index in 0 ..< 15 {
            history.append(.user(parts: [.text("Fictional question \(index)")]))
            history.append(.assistant(parts: [.text("Fictional project note \(index). \(paragraph)")]))
        }
        await chat.engine.applyHostedSession(CreateSessionResponse(
            sessionId: "fixture-session", model: "fictional-scripted", backend: "fixture", title: "Fictional notes", messages: history
        ))
        /// The newest answer is still being written, so its text can grow while the reader scrolls.
        func stream(_ delta: String) async {
            await chat.engine.receiveHostedEvent(.textDelta(sessionId: "fixture-session", messageId: "fixture-live", delta: delta))
        }
        await chat.engine.receiveHostedEvent(.messageStart(sessionId: "fixture-session", messageId: "fixture-live"))
        await stream("Fictional project note 15. \(paragraph)")
        let observation = DesktopChatScrollObservationCapture()
        let sink: (@Sendable (DesktopChatScrollObservation) -> Void)? = if instrumented {
            { @Sendable (value: DesktopChatScrollObservation) in observation.observe(value) }
        } else {
            nil
        }
        let hosting = NSHostingView(rootView: DesktopAskView(initialChat: chat, scrollObservation: sink)
            .environment(DesktopStore.preview()))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 860, height: 600),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { chat.detach()
            window.close()
        }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        func views(_ view: NSView) -> [NSScrollView] {
            (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap { views($0) }
        }
        var facts: [[String: Any]] = []
        var mappedScroll: NSScrollView?
        var reachedAtDeadline: Bool?
        func rectangle(_ rect: NSRect) -> [String: Double] {
            ["x": Double(rect.minX), "y": Double(rect.minY), "width": Double(rect.width), "height": Double(rect.height)]
        }
        func screenFrame(_ view: NSView) -> NSRect {
            window.convertToScreen(view.convert(view.bounds, to: nil))
        }
        func writeFacts(_ stage: String) throws {
            let captured = observation.value
            let elements = try? DesktopAccessibilityDriver.elements(in: hosting)
            let transcript = elements?.first { $0.accessibilityIdentifier() == "chat-transcript" }
            let jump = elements?.first { $0.accessibilityIdentifier() == "chat-jump-latest" }
            let latestGeometry = captured.observations.last { $0.kind == .geometry }
            let raw = latestGeometry?.raw
            let normalized = raw?.normalized(displayScale: window.backingScaleFactor)
            func geometry(_ value: DesktopChatScrollGeometry?) -> Any {
                guard let value else { return NSNull() }
                return ["contentEnd": value.contentEnd as Any? ?? NSNull(), "viewportHeight": value.viewportHeight as Any? ?? NSNull()]
            }
            let trace: [[String: Any]] = captured.observations.enumerated().map { index, event in
                [
                    "sequence": index,
                    "kind": event.kind.rawValue,
                    "raw": geometry(event.raw),
                    "prior": geometry(event.prior),
                    "candidate": geometry(event.candidate),
                    "decision": event.decision?.rawValue as Any? ?? NSNull(),
                    "displayScale": event.displayScale as Any? ?? NSNull(),
                    "evaluatedGeometry": geometry(event.prior),
                    "evaluatedFollowsLatest": event.followsLatest as Any? ?? NSNull(),
                    "evaluatedSelectsJump": event.followsLatest.map { !$0 } as Any? ?? NSNull(),
                    "target": event.target?.rawValue as Any? ?? NSNull(),
                    "requestedTarget": event.requestedTarget?.rawValue as Any? ?? NSNull(),
                ]
            }
            let candidates: [[String: Any]] = views(hosting).map { scroll in
                [
                    "nativeIdentifier": DesktopAccessibilityDriver.Element(object: scroll).accessibilityIdentifier() as Any? ?? NSNull(),
                    "windowMatches": scroll.window === window,
                    "mappedTarget": scroll === mappedScroll,
                    "frameInScreen": rectangle(screenFrame(scroll)),
                    "clipBounds": rectangle(scroll.contentView.bounds),
                    "documentBounds": scroll.documentView.map { rectangle($0.bounds) } as Any? ?? NSNull(),
                    "documentVisibleRect": scroll.documentView.map { rectangle($0.visibleRect) } as Any? ?? NSNull(),
                    "documentIsFlipped": scroll.documentView.map(\.isFlipped) as Any? ?? NSNull(),
                    "nativeEndGap": scroll.documentView.map {
                        $0.isFlipped ? $0.bounds.maxY - scroll.contentView.bounds.maxY : scroll.contentView.bounds.minY - $0.bounds.minY
                    } as Any? ?? NSNull(),
                ]
            }
            facts.append([
                "stage": stage,
                "variant": variant,
                "consumerObservationCount": captured.observations.count,
                "consumerObservationDropped": captured.dropped,
                "liveScrollNotifications": captured.liveCounts,
                "liveScrollNotificationsClipped": captured.liveClipped,
                "waitReachedBeforeDiagnostics": reachedAtDeadline as Any? ?? NSNull(),
                "rawContentEnd": raw?.contentEnd as Any? ?? NSNull(),
                "rawViewportHeight": raw?.viewportHeight as Any? ?? NSNull(),
                "windowDisplayScale": window.backingScaleFactor,
                "nearLatestAtWindowScale": normalized?.nearLatest as Any? ?? NSNull(),
                "jumpFrameInScreen": jump.map { rectangle($0.accessibilityFrame()) } as Any? ?? NSNull(),
                "nativeCandidates": candidates,
                "axTranscriptIdentifier": transcript?.accessibilityIdentifier() as Any? ?? NSNull(),
                "axFrameInScreen": transcript.map { rectangle($0.accessibilityFrame()) } as Any? ?? NSNull(),
                "axEnumerationSucceeded": elements != nil,
                "jumpPresent": elements
                    .map { $0.contains { $0.accessibilityIdentifier() == "chat-jump-latest" } } as Any? ?? NSNull(),
            ])
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
                .write(to: output.appendingPathComponent("chat-viewport-\(variant)-regression-state.txt"))
            if instrumented {
                try JSONSerialization.data(withJSONObject: ["observations": trace, "dropped": captured.dropped], options: [.sortedKeys])
                    .write(to: output.appendingPathComponent("chat-viewport-\(variant)-consumer-observations.txt"))
            }
        }
        func wait(_ stage: String, until: ContinuousClock.Instant? = nil, _ predicate: () -> Bool) async throws {
            reachedAtDeadline = nil
            try writeFacts("before-" + stage)
            let deadline = until ?? ContinuousClock.now + Self.stateDeadline
            var reached = false
            // A layout read can invalidate the next sample; retry within the same deadline.
            while ContinuousClock.now < deadline {
                if predicate(), predicate() { reached = true
                    break
                }
                try await Task.sleep(for: .milliseconds(20))
            }
            reached = reached && ContinuousClock.now < deadline
            reachedAtDeadline = reached
            try writeFacts("after-" + stage)
            if !reached {
                hosting.layoutSubtreeIfNeeded()
                hosting.displayIfNeeded()
                let bitmap = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
                hosting.cacheDisplay(in: hosting.bounds, to: bitmap)
                let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
                let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
                try png.write(to: output.appendingPathComponent("chat-viewport-\(variant)-failure-\(facts.count).png"))
            }
            XCTAssertTrue(reached, "The actual viewport did not reach: " + stage)
        }
        hosting.layoutSubtreeIfNeeded()
        try await wait("initial-overflow") {
            views(hosting).contains { ($0.documentView?.bounds.height ?? 0) > $0.contentView.bounds.height + 40 }
        }
        let transcriptAX = try DesktopAccessibilityDriver.element("chat-transcript", in: hosting)
        let pixel = 1 / window.backingScaleFactor
        func matches(_ first: NSRect, _ second: NSRect) -> Bool {
            abs(first.minX - second.minX) <= pixel && abs(first.minY - second.minY) <= pixel &&
                abs(first.width - second.width) <= pixel && abs(first.height - second.height) <= pixel
        }
        XCTAssertGreaterThan(transcriptAX.accessibilityFrame().width, 0)
        XCTAssertGreaterThan(transcriptAX.accessibilityFrame().height, 0)
        try writeFacts("mapping-owned-transcript")
        let candidates = views(hosting).filter { $0.window === window && matches(screenFrame($0), transcriptAX.accessibilityFrame()) }
        XCTAssertEqual(candidates.count, 1, "The owned AX transcript must map to one native scroll view by actual bounds")
        let scroll = try XCTUnwrap(candidates.first)
        let clip = scroll.contentView
        mappedScroll = scroll
        try writeFacts("mapped-owned-transcript")
        func geometryMatchesNative() -> Bool {
            guard let document = scroll.documentView,
                  let latest = observation.value.observations.last(where: { $0.kind == .geometry }),
                  let rawEnd = latest.raw?.contentEnd, let rawHeight = latest.raw?.viewportHeight,
                  let candidateEnd = latest.candidate?.contentEnd,
                  let candidateHeight = latest.candidate?.viewportHeight else { return false }
            let bounds = clip.bounds
            let gap = document.isFlipped ? document.bounds.maxY - bounds.maxY : bounds.minY - document.bounds.minY
            let end = gap + bounds.height
            return rawEnd.isFinite && rawHeight.isFinite && candidateEnd.isFinite && candidateHeight.isFinite && end.isFinite &&
                abs(rawEnd - end) <= pixel && abs(rawHeight - bounds.height) <= pixel &&
                abs(candidateEnd - end) <= pixel && abs(candidateHeight - bounds.height) <= pixel
        }
        func waitForAccurateGeometry(_ stage: String, until deadline: ContinuousClock.Instant) async throws {
            // Reading capture/native scalars cannot force SwiftUI layout or refresh the observed source.
            while !geometryMatchesNative(), ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(20))
            }
            let matched = geometryMatchesNative() && ContinuousClock.now < deadline
            XCTAssertTrue(matched, "Published scroll geometry must match its actual native viewport: " + stage)
            if !matched { try writeFacts("geometry-mismatch-" + stage) }
        }
        let liveNames: [(Notification.Name, String)] = [
            (NSScrollView.willStartLiveScrollNotification, "began"),
            (NSScrollView.didLiveScrollNotification, "changed"),
            (NSScrollView.didEndLiveScrollNotification, "ended"),
        ]
        let liveObservers = liveNames.map { name, phase in
            NotificationCenter.default.addObserver(forName: name, object: scroll, queue: .main) { _ in
                observation.observeLiveScroll(phase)
            }
        }
        defer { liveObservers.forEach { NotificationCenter.default.removeObserver($0) } }
        let originalNotifications = clip.postsFrameChangedNotifications
        clip.postsFrameChangedNotifications = true
        let changes = AskViewportFrameChanges()
        let observer = NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification, object: clip, queue: .main) { _ in
            MainActor.assumeIsolated { changes.record(clip.bounds.height) }
        }
        defer { NotificationCenter.default.removeObserver(observer)
            clip.postsFrameChangedNotifications = originalNotifications
        }
        var heartbeats = 0
        var growthSerial = 0
        var gestureSerial = 0
        for size in [NSSize(width: 860, height: 600), NSSize(width: 940, height: 680), NSSize(width: 860, height: 600)] {
            window.setContentSize(size)
            hosting.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(100))
            let document = try XCTUnwrap(scroll.documentView)
            func remainingToEnd() -> CGFloat {
                document.isFlipped ? document.bounds.maxY - clip.bounds.maxY : clip.bounds.minY - document.bounds.minY
            }
            func isAtEnd() -> Bool {
                // Accessibility can update row layout, so measure the physical end after the lookup.
                let jumpAbsent = (try? DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting)) == nil
                return remainingToEnd() <= 44 && jumpAbsent
            }
            try await wait("native-end-after-initial-layout-or-resize", isAtEnd)
            let height = clip.bounds.height
            changes.reset(height)
            if naturalBottomOnly {
                // A burst of small deltas must keep the same scroll hierarchy, viewport and
                // follow state. The native frame observer alone follows the formatted text.
                for token in [" A", " new", " **short", " line", "**", "."] {
                    await stream(token)
                    try await Task.sleep(for: .milliseconds(20))
                    XCTAssertTrue(scroll.documentView === document)
                    XCTAssertEqual(clip.bounds.height, height, accuracy: 1)
                    XCTAssertNil(try? DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting))
                }
                try await wait("native-end-after-token-burst", isAtEnd)
                for cycle in 0 ..< 2 {
                    await stream(
                        " Additional fictional draft text arrives while an earlier note is being read. It must not move the reader away from that note."
                    )
                    try await Task.sleep(for: .milliseconds(100))
                    var deadline = ContinuousClock.now + Self.stateDeadline
                    try await waitForAccurateGeometry("natural-first-growth-\(cycle)", until: deadline)
                    try await wait("natural-end-after-first-growth-\(cycle)", until: deadline, isAtEnd)
                    growthSerial += 1
                    let fragment = "Fictional stream fragment \(growthSerial)"
                    await stream(
                        " \(fragment). More response text follows the latest note. The native end target must remain visible as the paragraph grows and wraps across additional lines."
                    )
                    try await Task.sleep(for: .milliseconds(100))
                    deadline = ContinuousClock.now + Self.stateDeadline
                    try await waitForAccurateGeometry("natural-stream-growth-\(cycle)", until: deadline)
                    try await wait("natural-end-after-stream-growth-\(cycle)", until: deadline, isAtEnd)
                    XCTAssertLessThanOrEqual(remainingToEnd(), 44)
                    for _ in 0 ..< 3 {
                        try await Task.sleep(for: .milliseconds(20))
                        heartbeats += 1
                        XCTAssertEqual(clip.bounds.height, height, accuracy: 1 / window.backingScaleFactor)
                        XCTAssertTrue(isAtEnd(), "Streaming must retain the physical end after layout settles")
                    }
                }
                XCTAssertEqual(changes.observedHeights, [height], "Growth must not cause native viewport frame changes")
                continue // Additional no-wheel control; both original scenarios keep their complete gesture loops.
            }
            for cycle in 0 ..< 2 {
                gestureSerial += 1
                try writeFacts("before-local-wheel-cycle-\(cycle)")
                let liveBaseline = observation.value
                func gestureCompleted() -> Bool {
                    let current = observation.value
                    let priorBegan = liveBaseline.liveCounts["began", default: 0]
                    let priorEnded = liveBaseline.liveCounts["ended", default: 0]
                    let began = current.liveCounts["began", default: 0]
                    let ended = current.liveCounts["ended", default: 0]
                    return !liveBaseline.liveClipped && !current.liveClipped && priorBegan == priorEnded &&
                        began > priorBegan && ended > priorEnded && began == ended
                }
                func atTop() -> Bool {
                    document.isFlipped
                        ? abs(document.visibleRect.minY - document.bounds.minY) <= pixel
                        : abs(document.visibleRect.maxY - document.bounds.maxY) <= pixel
                }
                // A gesture plans its distance from the document height when it starts, and rows realised while
                // scrolling up can make the transcript taller. Scroll again from where it stopped, as a reader would.
                for attempt in 0 ..< 3 {
                    if attempt > 0 { gestureSerial += 1 }
                    try await DesktopScrollInput.scrollUp(scroll, in: window, evidence: "ask-state-\(variant)-scroll-\(gestureSerial)")
                    try await wait("local-wheel-gesture-ended-cycle-\(cycle)-\(attempt)", gestureCompleted)
                    if atTop() { break }
                }
                try await wait("physical-top-and-jump-after-local-wheel-cycle-\(cycle)") {
                    gestureCompleted() && atTop() && (try? DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting)) != nil
                }
                guard reachedAtDeadline == true else {
                    throw DesktopScrollInput.Failure(description: "The owned scroll gesture did not reach its completed top-and-Jump state")
                }
                try writeFacts("scrolled-top-cycle-\(cycle)")
                if document.isFlipped {
                    XCTAssertEqual(
                        document.visibleRect.minY,
                        document.bounds.minY,
                        accuracy: pixel,
                        "The real transcript must be at its top"
                    )
                } else {
                    XCTAssertEqual(
                        document.visibleRect.maxY,
                        document.bounds.maxY,
                        accuracy: pixel,
                        "The real transcript must be at its top"
                    )
                }
                XCTAssertNotNil(try DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting))
                XCTAssertEqual(clip.bounds.height, height, accuracy: 1 / window.backingScaleFactor)
                await stream(
                    " Additional fictional draft text arrives while an earlier note is being read. It must not move the reader away from that note."
                )
                try await Task.sleep(for: .milliseconds(100))
                try writeFacts("stream-growth-while-up-cycle-\(cycle)")
                if document.isFlipped {
                    XCTAssertEqual(document.visibleRect.minY, document.bounds.minY, accuracy: pixel)
                } else {
                    XCTAssertEqual(document.visibleRect.maxY, document.bounds.maxY, accuracy: pixel)
                }
                XCTAssertNotNil(try DesktopAccessibilityDriver.element("chat-jump-latest", in: hosting))
                try DesktopAccessibilityDriver.press("chat-jump-latest", in: hosting)
                try await wait("physical-end-after-jump-cycle-\(cycle)", isAtEnd)
                XCTAssertLessThanOrEqual(remainingToEnd(), 44)
                growthSerial += 1
                let fragment = "Fictional stream fragment \(growthSerial)"
                await stream(
                    " \(fragment). More response text follows the latest note. The native end target must remain visible as the paragraph grows and wraps across additional lines."
                )
                try await Task.sleep(for: .milliseconds(100))
                try await wait("visible-stream-growth-cycle-\(cycle)") {
                    (try? DesktopAccessibilityDriver.contains(fragment, in: hosting)) == true
                }
                let deadline = ContinuousClock.now + Self.stateDeadline
                if instrumented { try await waitForAccurateGeometry("stream-growth-cycle-\(cycle)", until: deadline) }
                try await wait("physical-end-after-stream-growth-cycle-\(cycle)", until: deadline, isAtEnd)
                XCTAssertLessThanOrEqual(remainingToEnd(), 44)
                for _ in 0 ..< 3 {
                    try await Task.sleep(for: .milliseconds(20))
                    heartbeats += 1
                    XCTAssertEqual(clip.bounds.height, height, accuracy: 1 / window.backingScaleFactor)
                    XCTAssertTrue(isAtEnd(), "Streaming must retain the physical end after layout settles")
                }
            }
            XCTAssertEqual(changes.observedHeights, [height], "Jump visibility must not cause native viewport frame changes")
        }
        XCTAssertEqual(heartbeats, 18, "The mounted main actor must continue processing while scrolling and resizing")
    }

    func testValidatedSettingsUpdateRefreshesMountedAskAndDisablingTheModelBlocksSendAgain() async throws {
        AskModelFixtureProtocol.modelAvailable = false
        AskModelFixtureProtocol.modelStatus = 200
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AskModelFixtureProtocol.self]
        // Not invalidated at the end: the mounted page keeps checking for a model every few seconds until it is
        // torn down, and a request on an invalidated session ends the whole test process.
        let session = URLSession(configuration: configuration)
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8)
        )
        let api = try DesktopAPI(connection: connection, sessionOverride: session)
        let store = DesktopStore(startRuntime: false)
        store.api = api
        let chat = DesktopChat()
        let hosting = NSHostingView(rootView: DesktopAskView(initialChat: chat).environment(store))
        hosting.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(
            contentRect: hosting.frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { chat.detach()
            window.contentView = nil
            window.close()
        }
        func wait(_ predicate: () -> Bool) async throws {
            let deadline = ContinuousClock.now + Self.stateDeadline
            while !predicate(), ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertTrue(predicate())
        }
        try await wait { chat.needsModel && !chat.checkingModel }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        XCTAssertTrue(try DesktopAccessibilityDriver.element("chat-setup-model", in: hosting).isAccessibilityEnabled())
        try DesktopAccessibilityDriver.type("A fictional question", into: "chat-input", in: hosting)
        XCTAssertFalse(try DesktopAccessibilityDriver.element("chat-send", in: hosting).isAccessibilityEnabled())
        let before = AskModelFixtureProtocol.modelGets
        // The Settings path publishes this same validated HTTP overview after saving a model choice.
        AskModelFixtureProtocol.modelAvailable = true
        try await store.observeModelOverview(api.admin.modelOverview())
        try await wait { !chat.needsModel && !chat.checkingModel && chat.model?.available == true }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(try DesktopAccessibilityDriver.element("chat-send", in: hosting).isAccessibilityEnabled())
        XCTAssertNil(try? DesktopAccessibilityDriver.element("chat-setup-model", in: hosting))
        XCTAssertTrue(hosting.window === window, "Settings changes must update the existing Ask view")
        AskModelFixtureProtocol.modelAvailable = false
        try await store.observeModelOverview(api.admin.modelOverview())
        try await wait { chat.needsModel && !chat.checkingModel }
        XCTAssertGreaterThan(
            AskModelFixtureProtocol.modelGets,
            before + 2,
            "Ask must independently refresh current API state after each Settings change"
        )
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(try DesktopAccessibilityDriver.element("chat-send", in: hosting).isAccessibilityEnabled())
        XCTAssertTrue(try DesktopAccessibilityDriver.element("chat-setup-model", in: hosting).isAccessibilityEnabled())
    }

    func testObservedUnconfiguredModelBlocksSendingAndOffersNativeSetup() async throws {
        AskModelFixtureProtocol.modelAvailable = false
        AskModelFixtureProtocol.modelStatus = 200
        AskModelFixtureProtocol.posts = 0
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AskModelFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8)
        )
        let api = try DesktopAPI(connection: connection, sessionOverride: session)
        let chat = DesktopChat()
        chat.attach(api)
        defer { chat.detach() }
        await chat.checkModel(api)
        XCTAssertTrue(chat.needsModel)
        chat.input = "A fictional question"
        await chat.send()
        XCTAssertEqual(AskModelFixtureProtocol.posts, 0, "Known missing models must lead to setup before a doomed send")
        try await DesktopSnapshotRenderer.render(
            DesktopAskView(initialChat: chat).environment(DesktopStore(startRuntime: false)), name: "ask-needs-model", size: CGSize(
                width: 860,
                height: 600
            )
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Choose an AI model to get answers", in: view))
            XCTAssertEqual(try DesktopAccessibilityDriver.element("chat-setup-model", in: view).accessibilityLabel(), "Choose a model")
            XCTAssertTrue(try DesktopAccessibilityDriver.element("chat-setup-model", in: view).isAccessibilityEnabled())
            XCTAssertFalse(try DesktopAccessibilityDriver.element("chat-send", in: view).isAccessibilityEnabled())
            for retired in ["Set up answers", "Check model connection", "Check connection", "Check again"] {
                XCTAssertFalse(try DesktopAccessibilityDriver.contains(retired, in: view))
            }
        }
    }

    func testOpeningAskChecksTheModelOnceAndEachSettingsChangeChecksAgain() async throws {
        AskModelFixtureProtocol.modelAvailable = true
        AskModelFixtureProtocol.modelStatus = 200
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AskModelFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8)
        )
        let api = try DesktopAPI(connection: connection, sessionOverride: session)
        let chat = DesktopChat()
        let before = AskModelFixtureProtocol.modelGets
        // The page binds the chat, comes to the front and asks for the model of the current Settings, all at once.
        chat.attach(api)
        defer { chat.detach() }
        let frontmost = chat.requestModelCheck(in: nil)
        await chat.checkModel(api, revision: 0)
        await frontmost?.value
        XCTAssertEqual(AskModelFixtureProtocol.modelGets - before, 1, "Opening Ask must ask the library for its model once")
        XCTAssertFalse(chat.checkingModel)
        XCTAssertFalse(chat.needsModel)
        await chat.checkModel(api, revision: 1)
        XCTAssertEqual(AskModelFixtureProtocol.modelGets - before, 2, "A Settings change must check the model again")
        XCTAssertFalse(chat.checkingModel)
    }

    func testFailedModelCheckDoesNotInventAnUnconfiguredModelOrSendAQuestion() async throws {
        AskModelFixtureProtocol.modelStatus = 503
        AskModelFixtureProtocol.posts = 0
        defer { AskModelFixtureProtocol.modelStatus = 200 }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AskModelFixtureProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let connection = try JSONDecoder().decode(
            DesktopConnection.self,
            from: Data(#"{"url":"http://localhost","token":"fixture-token"}"#.utf8)
        )
        let chat = DesktopChat()
        let api = try DesktopAPI(connection: connection, sessionOverride: session)
        chat.attach(api)
        defer { chat.detach() }
        await chat.checkModel(api)
        XCTAssertNil(chat.model)
        XCTAssertFalse(chat.needsModel, "An outage cannot be treated as proof that no model is configured")
        XCTAssertNotNil(chat.modelCheckFailure)
        chat.input = "A fictional question"
        await chat.send()
        XCTAssertEqual(AskModelFixtureProtocol.posts, 0)
    }

    func testNetworkFailureIsOnePlainSentenceWithoutRepairButtons() async throws {
        let chat = DesktopChat()
        chat.failure = "Your connection was interrupted. Reconnecting…"
        for (name, session) in [("ask-network-repair", nil), ("ask-existing-conversation-repair", "fictional-existing-session")] {
            chat.sessionId = session
            try await DesktopSnapshotRenderer.render(
                DesktopAskView(initialChat: chat).environment(DesktopStore(startRuntime: false)),
                name: name,
                size: CGSize(width: 860, height: 600)
            ) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Reconnecting", in: view))
                for retired in ["Check connection", "Reopen conversation", "Check again", "Choose a model"] {
                    XCTAssertFalse(try DesktopAccessibilityDriver.contains(retired, in: view))
                }
            }
        }
    }

    func testSearchZeroHitsNamesTheCompletedQueryInsteadOfRepeatingIntroduction() async throws {
        try await DesktopSnapshotRenderer.render(
            DesktopSearchView(initialQuery: "fictional launch", initialCompletedQuery: "fictional launch")
                .environment(DesktopStore(startRuntime: false)),
            name: "search-no-results",
            size: CGSize(width: 860, height: 600)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("No results for", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("fictional launch", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Search your information", in: view))
        }
    }
}
