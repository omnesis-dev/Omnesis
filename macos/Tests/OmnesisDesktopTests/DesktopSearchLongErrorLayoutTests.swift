// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// A long gateway Search message at the declared Library minimum, served over owned HTTP in both appearances.
@MainActor
final class DesktopSearchLongErrorLayoutTests: XCTestCase {
    private struct Root: View {
        @Environment(DesktopStore.self) private var store
        var body: some View {
            DesktopSearchView(context: store.apiContext).id(store.apiContextEpoch)
        }
    }

    private func wait(_ condition: @MainActor () async throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            let ready = try await condition()
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            if ready { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw URLError(.timedOut)
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func control(
        _ fixture: ScriptedAgentFixture, path: String, session: URLSession, routes: [String: Any]? = nil
    ) async throws
        -> [[String: Any]] {
        var request = URLRequest(url: fixture.url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let routes {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: ["routes": routes])
        }
        let (data, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return path == "fixture-context-status" ? try XCTUnwrap(body["requests"] as? [[String: Any]]) : []
    }

    private func settle(_ scroll: NSScrollView) async throws {
        var previous: NSRect?, stable = 0
        try await wait {
            guard let document = scroll.documentView, scroll.contentView.bounds.height > 0,
                  document.bounds.height > 0 else { return false }
            let current = document.bounds
            if current == previous { stable += 1 } else { stable = 0 }
            previous = current
            return stable >= 3
        }
    }

    private func scroll(_ scroll: NSScrollView, toEnd: Bool, pixel: CGFloat) async throws {
        let document = try XCTUnwrap(scroll.documentView)
        let overflow = max(0, document.bounds.height - scroll.contentView.bounds.height)
        let top = document.isFlipped ? document.bounds.minY : document.bounds.minY + overflow
        let bottom = document.isFlipped ? document.bounds.minY + overflow : document.bounds.minY
        scroll.contentView.scroll(to: NSPoint(x: scroll.contentView.bounds.origin.x, y: toEnd ? bottom : top))
        scroll.reflectScrolledClipView(scroll.contentView)
        try await settle(scroll)
        XCTAssertEqual(scroll.contentView.bounds.origin.y, toEnd ? bottom : top, accuracy: pixel)
    }

    private func viewport(_ scroll: NSScrollView, window: NSWindow) -> NSRect {
        window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil))
    }

    private func assertFits(
        _ frame: NSRect, in container: NSRect, pixel: CGFloat, _ what: String,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertTrue([frame.minX, frame.minY, frame.width, frame.height].allSatisfy(\.isFinite), file: file, line: line)
        XCTAssertGreaterThan(frame.width, 0, file: file, line: line)
        XCTAssertGreaterThan(frame.height, 0, file: file, line: line)
        XCTAssertTrue(
            container.insetBy(dx: -pixel, dy: -pixel).contains(frame),
            "\(what) must fit; frame=\(frame), container=\(container)", file: file, line: line
        )
    }

    func testLongGatewaySearchMessageScrollsOnItsOwnWhileQueryAndSearchStayInTheWindow() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let message = (1 ... 40).map {
            "Invented guidance line \($0) of 40: the fictional notes index is checking its keyword shards, " +
                "and search will answer again once that check has finished."
        }.joined(separator: "\n")
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = try DesktopAPI(connection: connection)
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        var visit = 0
        do {
            try await DesktopSnapshotRenderer.renderVisibleWindow(
                Root().environment(store), name: "search-long-error-declared-minimum", size: CGSize(width: 860, height: 600)
            ) { hosting in
                let window = try XCTUnwrap(hosting.window)
                let appearance = try XCTUnwrap(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]))
                let pixel = 1 / window.backingScaleFactor
                let sent = visit * 2
                _ = try await self.control(fixture, path: "fixture-config", session: session, routes: [
                    "POST /search": ["status": 500, "body": ["error": message]],
                ])
                let query = "Fictional long guidance \(visit)"
                try DesktopAccessibilityDriver.type(query, into: "library-search-input", in: hosting)
                try await self.wait {
                    try DesktopAccessibilityDriver.element("library-search-submit", in: hosting).isAccessibilityEnabled()
                }
                try DesktopAccessibilityDriver.press("library-search-submit", in: hosting)
                try await self.wait {
                    let shown = try? DesktopAccessibilityDriver.element("library-search-error", in: hosting)
                    return (shown?.accessibilityTextValue() ?? shown?.accessibilityLabel()) == message &&
                        (try? DesktopAccessibilityDriver.element("library-search-submit", in: hosting).isAccessibilityEnabled()) == true
                }
                let requests = try await self.control(fixture, path: "fixture-context-status", session: session)
                XCTAssertEqual(requests.count, sent + 1, "One press sends exactly one search")
                XCTAssertEqual((requests.last?["body"] as? [String: Any])?["text"] as? String, query)

                let scrolls = self.descendants(hosting).compactMap { $0 as? NSScrollView }.filter {
                    $0.window === window && !$0.isHiddenOrHasHiddenAncestor
                }
                XCTAssertEqual(scrolls.count, 1, "The error owns the only scrolling surface; no empty results list remains")
                let scroll = try XCTUnwrap(scrolls.first)
                try await self.settle(scroll)
                let document = try XCTUnwrap(scroll.documentView)
                XCTAssertGreaterThan(document.bounds.height, scroll.contentView.bounds.height + pixel, "The message overflows")
                XCTAssertLessThanOrEqual(document.bounds.width, scroll.contentView.bounds.width + pixel, "Text wraps")

                let input = try DesktopAccessibilityDriver.element("library-search-input", in: hosting)
                let submit = try DesktopAccessibilityDriver.element("library-search-submit", in: hosting)
                let inputFrame = input.accessibilityFrame(), submitFrame = submit.accessibilityFrame()
                self.assertFits(inputFrame, in: window.frame, pixel: pixel, "The query field")
                self.assertFits(submitFrame, in: window.frame, pixel: pixel, "The Search button")
                XCTAssertEqual(input.accessibilityTextValue(), query)

                try await self.scroll(scroll, toEnd: false, pixel: pixel)
                let start = self.viewport(scroll, window: window)
                let errorTop = try DesktopAccessibilityDriver.element("library-search-error", in: hosting).accessibilityFrame()
                XCTAssertGreaterThan(errorTop.height, start.height, "The complete message is taller than its viewport")
                XCTAssertLessThanOrEqual(errorTop.maxY, start.maxY + pixel, "The message starts inside the viewport")
                XCTAssertGreaterThan(errorTop.maxY, start.minY)
                XCTAssertLessThanOrEqual(start.maxY, inputFrame.minY + pixel, "The message sits below the query field")

                try await self.scroll(scroll, toEnd: true, pixel: pixel)
                let end = self.viewport(scroll, window: window)
                let errorEnd = try DesktopAccessibilityDriver.element("library-search-error", in: hosting).accessibilityFrame()
                XCTAssertGreaterThanOrEqual(errorEnd.minY, end.minY - pixel, "The message's end is reachable")
                XCTAssertLessThan(errorEnd.minY, end.maxY)
                XCTAssertEqual(input.accessibilityFrame(), inputFrame, "The query field stays put while the message scrolls")
                XCTAssertEqual(submit.accessibilityFrame(), submitFrame, "The Search button stays put while the message scrolls")
                // Geometry is measured before any capture, so a capture refused by the session still
                // leaves the layout evidence; the visual review then needs both captured ends.
                try await self.scroll(scroll, toEnd: false, pixel: pixel)
                try await DesktopSnapshotRenderer.captureOwnedWindow(
                    window, output: output, name: "search-long-error-start", appearance: appearance, requireActive: true
                )
                try await self.scroll(scroll, toEnd: true, pixel: pixel)
                try await DesktopSnapshotRenderer.captureOwnedWindow(
                    window, output: output, name: "search-long-error-end", appearance: appearance, requireActive: true
                )

                _ = try await self.control(fixture, path: "fixture-config", session: session, routes: [
                    "POST /search": ["body": ["results": [[
                        "documentId": "invented-long-retry", "sourceId": "example:notes", "documentType": "note",
                        "title": "Invented recovered note", "sourceCreatedAt": "2030-01-01T12:00:00Z",
                        "chunkText": "The fictional retry found the note.", "score": 1,
                    ]]]],
                ])
                try DesktopAccessibilityDriver.press("library-search-submit", in: hosting)
                try await self.wait {
                    (try? DesktopAccessibilityDriver.element("search-document-invented-long-retry", in: hosting)) != nil
                }
                XCTAssertThrowsError(try DesktopAccessibilityDriver.element("library-search-error", in: hosting))
                XCTAssertEqual(try DesktopAccessibilityDriver.element("library-search-input", in: hosting).accessibilityTextValue(), query)
                let after = try await self.control(fixture, path: "fixture-context-status", session: session)
                XCTAssertEqual(after.count, sent + 2, "Only the explicit second press searched again")
                XCTAssertTrue(store.apiContext === context && context.isCurrent)
                XCTAssertEqual(store.apiContextEpoch, epoch)
                visit += 1
            }
            XCTAssertEqual(visit, 2, "Both appearances were measured")
        } catch {
            store.api = nil
            context.invalidate()
            await context.drain()
            throw error
        }
        store.api = nil
        context.invalidate()
        await context.drain()
    }
}
