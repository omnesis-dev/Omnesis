// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Uses the actual document view pushed inside one window, not Search navigation.
@MainActor
private struct DocumentReaderPageFixture: View {
    let store: DesktopStore
    let context: DesktopAPIContext
    let selection: DesktopDocumentSelection
    @State private var presented = true
    var body: some View { NavigationStack { page } }

    private var page: some View {
        Text("Fictional document library")
            .desktopPage(isPresented: $presented) {
                DesktopDocumentView(selection: selection, context: context).environment(store)
            }
    }
}

@MainActor
final class DocumentReaderLayoutTests: XCTestCase {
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

    private func control(_ url: URL, _ path: String, session: URLSession, body: [String: Any]? = nil) async throws -> [String: Any] {
        var request = URLRequest(url: url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testDocumentReaderOpensInTheWindowWithItsWholeBodyReachable() async throws {
        // Keep one control connection across the matrix. Each case replaces all routes,
        // creates its own API context and drains it before the next configuration.
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        var completed = 0
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            for width in [CGFloat(860), CGFloat(720)] {
                for scenario in ["normal", "long", "error", "loading"] {
                    try await exercise(scenario, appearance: appearance, parentWidth: width, fixture: fixture, session: session)
                    completed += 1
                }
            }
        }
        XCTAssertEqual(completed, 16)
    }

    private func exercise(
        _ scenario: String,
        appearance: NSAppearance.Name,
        parentWidth: CGFloat,
        fixture: ScriptedAgentFixture,
        session: URLSession
    ) async throws {
        let id = "fictional-reader-document-" + UUID().uuidString
        let loadedTitle = scenario == "long" ? "A fictional planning document whose title is long enough to wrap onto a second line"
            : "Fictional indexed document"
        let finalParagraph = "Fictional final paragraph. The complete indexed document ends here."
        let body = scenario == "long" ? String(
            repeating: "A fictional planning note retains its complete wording and reading order. This paragraph has no external actions.\n\n",
            count: 30
        ) + finalParagraph : finalParagraph
        let response: [String: Any] = [
            "id": id, "provider_id": "example", "source_id": "example:notes", "external_id": "fictional-note",
            "title": loadedTitle, "content": body, "content_hash": "fictional-content-hash", "metadata": [String: String](),
            "source_created_at": "2026-01-01T12:00:00Z",
        ]
        let failureBody: [String: Any] = ["error": "internal_error"]
        let route: [String: Any] = [
            "status": scenario == "error" ? 500 : 200,
            "hold": scenario == "loading",
            "body": scenario == "error" ? failureBody : response,
        ]
        _ = try await control(fixture.url, "fixture-config", session: session, body: ["routes": ["GET /documents/" + id: route]])
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        let context = try DesktopAPIContext(api: DesktopAPI(connection: connection), id: 1)
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        let selection = DesktopDocumentSelection(id: id, title: "Selected fictional document", originalURL: URL(string: "https://original.example.com/note"))
        let suite = "dev.omnesis.document-layout." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let hosting = NSHostingView(rootView: DocumentReaderPageFixture(store: store, context: context, selection: selection)
            .frame(width: parentWidth, height: 600).omnesisTheme()
            .defaultAppStorage(defaults).environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark))
        hosting.sizingOptions = []
        hosting.autoresizingMask = [.width, .height]
        hosting.frame = NSRect(x: 0, y: 0, width: parentWidth, height: 600)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.setContentSize(NSSize(width: parentWidth, height: 600))
        window.center()
        window.makeKeyAndOrderFront(nil)
        do {
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait {
                switch scenario {
                case "loading": return (try? DesktopAccessibilityDriver.element("chat-document-loading", in: hosting)) != nil
                case "error": return (try? DesktopAccessibilityDriver.element("chat-document-error", in: hosting)) != nil
                default: return (try? DesktopAccessibilityDriver.element("chat-document-content", in: hosting)) != nil
                }
            }
            XCTAssertNil(window.attachedSheet, "The reader opens inside the window, never as a sheet")
            let pixel = 1 / window.backingScaleFactor
            let viewport = window.convertToScreen(hosting.convert(hosting.bounds, to: nil)).insetBy(dx: -pixel, dy: -pixel)
            let title = try DesktopAccessibilityDriver.element("chat-document-title", in: hosting)
            XCTAssertTrue(viewport.contains(title.accessibilityFrame()))
            switch scenario {
            case "loading":
                XCTAssertEqual(title.accessibilityTextValue() ?? title.accessibilityLabel(), "Selected fictional document")
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Opening the source document…", in: hosting))
            case "error":
                let error = try DesktopAccessibilityDriver.element("chat-document-error", in: hosting)
                XCTAssertTrue(viewport.contains(error.accessibilityFrame()))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("internal_error", in: hosting), "Raw errors never reach the page")
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("500", in: hosting))
            default:
                XCTAssertEqual(title.accessibilityTextValue() ?? title.accessibilityLabel(), loadedTitle)
                XCTAssertNotNil(try? DesktopAccessibilityDriver.element("chat-document-original", in: hosting))
                let scrolls = descendants(hosting).compactMap { $0 as? NSScrollView }.filter { $0.window === window }
                let scroll = try XCTUnwrap(scrolls.max { $0.bounds.height < $1.bounds.height })
                let document = try XCTUnwrap(scroll.documentView)
                // The body is laid out after the page appears and the document grows as it is, so scroll to the end
                // again on each look, as a reader who keeps scrolling would.
                try await wait {
                    scroll.contentView.scroll(to: NSPoint(
                        x: 0,
                        y: document.isFlipped ? max(0, document.bounds.maxY - scroll.contentView.bounds.height) : document.bounds.minY
                    ))
                    scroll.reflectScrolledClipView(scroll.contentView)
                    let finale = try DesktopAccessibilityDriver.elements(in: hosting).first {
                        ($0.accessibilityTextValue() ?? $0.accessibilityLabel())?.contains(finalParagraph) == true
                    }
                    return finale.map { viewport.intersects($0.accessibilityFrame()) } ?? false
                }
            }
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            try await DesktopSnapshotRenderer.captureOwnedWindow(
                window,
                output: output,
                name: "document-reader-" + scenario + "-" + String(Int(parentWidth)),
                appearance: appearance,
                requireActive: true
            )
        } catch {
            window.close()
            _ = try? await control(fixture.url, "fixture-release", session: session, body: [:])
            context.invalidate()
            await context.drain()
            throw error
        }
        window.close()
        _ = try? await control(fixture.url, "fixture-release", session: session, body: [:])
        context.invalidate()
        await context.drain()
    }
}
