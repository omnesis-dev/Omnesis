// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Exercises the real Search view and SDK through owned HTTP, without inference or external input.
@MainActor
final class DesktopSearchFailureTests: XCTestCase {
    private struct Root: View {
        @Environment(DesktopStore.self) private var store
        var body: some View {
            DesktopSearchView(context: store.apiContext).id(store.apiContextEpoch)
        }
    }

    private struct Mounted { let store: DesktopStore
        let host: NSView
        let window: NSWindow
    }

    private enum Failure: Error { case refused }

    private enum Phase: String {
        case setup, materialize, mountInput, configure, type, submitEnabled, beforeStatus, press, outcome, verify
        case retryConfigure, retryPress, retryResult, oldConfigure, newConfigure, oldRequest, replaceContext
        case resetInput, releaseOld, drainOld, currentType, currentPress, currentOutcome, cleanup, cleanupTasks, completed
    }

    private enum Field: String, CaseIterable {
        case inputFound, submitEnabled, countMatches, queryMatches, messagePresent, inputReset, tasksEmpty, resultFound
    }

    private var phase = Phase.setup
    private var caseIndex: Int?
    private var checkEvaluated = false
    private var lastRequestCount: Int?
    private var facts: [Field: Bool] = [:]
    private var failureRecorded = false

    private func begin(_ phase: Phase) {
        self.phase = phase
        checkEvaluated = false
        lastRequestCount = nil
        facts.removeAll(keepingCapacity: true)
    }

    private func fact(_ value: Bool, _ field: Field) -> Bool {
        facts[field] = value
        return value
    }

    private func recordFailure(_ error: Error) {
        guard !failureRecorded else { return }
        failureRecorded = true
        // Cached facts describe the last evaluated predicate, not an atomic snapshot or error cause.
        var line = "search-failure-fixture phase=" + phase.rawValue
        line += " caseObserved=" + String(caseIndex != nil) + " caseIndex=" + String(caseIndex ?? 0)
        line += " checkEvaluated=" + String(checkEvaluated)
        line += " caughtIsTimeout=" + String((error as? URLError)?.code == .timedOut)
        line += " requestCountObserved=" + String(lastRequestCount != nil) + " requestCount=" + String(lastRequestCount ?? 0)
        for field in Field.allCases {
            line += " " + field.rawValue + "Observed=" + String(facts[field] != nil)
            line += " " + field.rawValue + "=" + String(facts[field] ?? false)
        }
        // XCTest can report a later framework teardown error instead of the caught one, so the
        // test's own failure names the phase and whether the caught error was a wait timeout.
        XCTFail("Search fixture failed in phase \(phase.rawValue); caught timeout: \((error as? URLError)?.code == .timedOut)")
        line += "\n"
        if line.utf8.count <= 2048 { try? FileHandle.standardError.write(contentsOf: Data(line.utf8)) }
    }

    private func wait(_ condition: @MainActor () async throws -> Bool) async throws {
        do {
            let deadline = ContinuousClock.now + .seconds(3)
            while ContinuousClock.now < deadline {
                checkEvaluated = true
                lastRequestCount = nil
                facts.removeAll(keepingCapacity: true)
                let ready = try await condition()
                guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
                if ready { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            throw URLError(.timedOut)
        } catch {
            recordFailure(error)
            throw error
        }
    }

    private func control(
        _ fixture: ScriptedAgentFixture,
        path: String,
        session: URLSession,
        routes: [String: Any]? = nil
    ) async throws
        -> [[String: Any]] {
        var request = URLRequest(url: fixture.url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let routes {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: ["routes": routes])
        }
        if path == "fixture-release" { request.httpMethod = "POST" }
        do {
            let (bytes, response) = try await session.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure.refused }
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
            guard path == "fixture-context-status" else { return [] }
            // The page also asks how search stands, by itself.
            return try XCTUnwrap(body["requests"] as? [[String: Any]]).filter { $0["path"] as? String != "/search/readiness" }
        } catch {
            recordFailure(error)
            throw error
        }
    }

    private func api(_ fixture: ScriptedAgentFixture) throws -> DesktopAPI {
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        return try DesktopAPI(connection: connection)
    }

    private func mount(_ api: DesktopAPI) async throws -> Mounted {
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.api = api
        let host = NSHostingView(rootView: Root().environment(store))
        host.sizingOptions = []
        host.autoresizingMask = [.width, .height]
        host.frame = NSRect(x: 0, y: 0, width: 860, height: 600)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        do {
            begin(.materialize)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            begin(.mountInput)
            try await wait { self.fact((try? DesktopAccessibilityDriver.element("library-search-input", in: host)) != nil, .inputFound) }
            return Mounted(store: store, host: host, window: window)
        } catch {
            recordFailure(error)
            window.contentView = nil
            window.close()
            let context = store.apiContext
            store.api = nil
            await context?.drain()
            api.session.invalidateAndCancel()
            throw error
        }
    }

    private func close(_ mounted: Mounted, contexts: [DesktopAPIContext], apis: [DesktopAPI]) async throws {
        begin(.cleanup)
        mounted.window.orderOut(nil)
        mounted.window.contentView = nil
        mounted.window.close()
        mounted.store.api = nil
        for context in contexts {
            context.invalidate()
            await context.drain()
        }
        for api in apis {
            api.session.invalidateAndCancel()
        }
        var failure: Error?
        for api in apis {
            do {
                begin(.cleanupTasks)
                try await wait {
                    await self.fact(withCheckedContinuation { continuation in
                        api.session.getAllTasks { continuation.resume(returning: $0.isEmpty) }
                    }, .tasksEmpty)
                }
            } catch { recordFailure(error)
                if failure == nil { failure = error }
            }
        }
        if let failure { throw failure }
    }

    private func containsMessage(_ expected: String, in mounted: Mounted) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: mounted.host).contains {
            ($0.accessibilityTextValue() ?? $0.accessibilityLabel()) == expected && $0.accessibilityFrame().height > 0
        }
    }

    func testActualSearchFailuresKeepHumanGuidanceAndAllowOnlyExplicitRetry() async throws {
        failureRecorded = false
        caseIndex = nil
        begin(.setup)
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let api = try api(fixture)
        let mounted = try await mount(api)
        let context = try XCTUnwrap(mounted.store.apiContext)
        let epoch = mounted.store.apiContextEpoch
        let message = "The fictional notes index is being checked. Try the search again shortly."
        let fallback = "Search could not finish. Try again."
        // The library's own wording never reaches the page; each failure reads as one plain sentence.
        let cases: [(status: Int, body: Any, expected: String)] = [
            (500, ["error": message], fallback),
            (500, ["error": " \n\t"], fallback),
            (500, "<html>Invented upstream failure</html>", fallback),
            (500, ["diagnostic": "Invented private response detail"], fallback),
            (200, [:], fallback),
            (401, ["error": "Invented refused message"], "This Mac is no longer signed in to your library."),
            (403, ["error": "Invented refused message"], "This Mac does not have permission to do that."),
        ]
        do {
            for (index, item) in cases.enumerated() {
                caseIndex = index
                begin(.configure)
                _ = try await control(fixture, path: "fixture-config", session: session, routes: [
                    "POST /search": ["status": item.status, "body": item.body],
                ])
                let query = "Fictional notes \(index)"
                begin(.type)
                try DesktopAccessibilityDriver.type(query, into: "library-search-input", in: mounted.host)
                begin(.submitEnabled)
                try await wait { try self.fact(
                    DesktopAccessibilityDriver.element("library-search-submit", in: mounted.host).isAccessibilityEnabled(),
                    .submitEnabled
                )
                }
                begin(.beforeStatus)
                let before = try await control(fixture, path: "fixture-context-status", session: session)
                XCTAssertEqual(before.count, index, "Typing cannot issue a search or retry automatically")
                begin(.press)
                try DesktopAccessibilityDriver.press("library-search-submit", in: mounted.host)
                begin(.outcome)
                try await wait {
                    let observed = try await self.control(fixture, path: "fixture-context-status", session: session)
                    self.lastRequestCount = observed.count
                    return try self.fact(observed.count == index + 1, .countMatches) &&
                        self.fact((observed.last?["body"] as? [String: Any])?["text"] as? String == query, .queryMatches) &&
                        self.fact((try? self.containsMessage(item.expected, in: mounted)) == true, .messagePresent) &&
                        self.fact(
                            DesktopAccessibilityDriver.element("library-search-submit", in: mounted.host).isAccessibilityEnabled(),
                            .submitEnabled
                        )
                }
                begin(.verify)
                XCTAssertTrue(try containsMessage(item.expected, in: mounted))
                let input = try DesktopAccessibilityDriver.element("library-search-input", in: mounted.host)
                XCTAssertEqual(input.accessibilityTextValue(), query)
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Invented upstream failure", in: mounted.host))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Invented private response detail", in: mounted.host))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Invented refused message", in: mounted.host))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains(message, in: mounted.host))
                let seen = try await control(fixture, path: "fixture-context-status", session: session)
                XCTAssertEqual(seen.count, index + 1)
                XCTAssertTrue(seen.allSatisfy { $0["method"] as? String == "POST" && $0["path"] as? String == "/search" })
                XCTAssertEqual((seen.last?["body"] as? [String: Any])?["text"] as? String, query)
                XCTAssertTrue(mounted.store.apiContext === context && context.isCurrent)
                XCTAssertEqual(mounted.store.apiContextEpoch, epoch)
            }
            caseIndex = nil
            begin(.retryConfigure)
            _ = try await control(fixture, path: "fixture-config", session: session, routes: [
                "POST /search": ["body": ["results": [[
                    "documentId": "invented-search-retry", "sourceId": "example:notes", "documentType": "note",
                    "title": "Invented recovered search", "sourceCreatedAt": "2030-01-01T12:00:00Z",
                    "chunkText": "The fictional retry returned the requested note.", "score": 1,
                ]]]],
            ])
            let beforeRetry = try await control(fixture, path: "fixture-context-status", session: session)
            XCTAssertEqual(beforeRetry.count, cases.count)
            begin(.retryPress)
            try DesktopAccessibilityDriver.press("library-search-submit", in: mounted.host)
            begin(.retryResult)
            try await wait { self.fact(
                (try? DesktopAccessibilityDriver.element("search-document-invented-search-retry", in: mounted.host)) != nil,
                .resultFound
            ) }
            begin(.verify)
            for expected in Set(cases.map(\.expected)) {
                XCTAssertFalse(try containsMessage(expected, in: mounted))
            }
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("The fictional retry returned the requested note.", in: mounted.host))
            let afterRetry = try await control(fixture, path: "fixture-context-status", session: session)
            XCTAssertEqual(afterRetry.count, cases.count + 1)
            XCTAssertTrue(afterRetry.allSatisfy { $0["method"] as? String == "POST" && $0["path"] as? String == "/search" })
        } catch {
            recordFailure(error)
            let original = error
            do { try await close(mounted, contexts: [context], apis: [api]) } catch {
                XCTFail("The owned Search fixture did not finish cleanup")
            }
            throw original
        }
        try await close(mounted, contexts: [context], apis: [api])
        begin(.completed)
    }

    func testRetiredHeldSearchFailureCannotReplaceCurrentLibraryGuidance() async throws {
        failureRecorded = false
        caseIndex = nil
        begin(.setup)
        let first = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { first.stop() }
        let second = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { second.stop() }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let oldMessage = "The fictional previous library refused its search."
        let newMessage = "The fictional current library is checking its notes. Try again shortly."
        // Neither library's own wording reaches the page; a failed search reads as this one sentence.
        let fallback = "Search could not finish. Try again."
        begin(.oldConfigure)
        _ = try await control(first, path: "fixture-config", session: session, routes: [
            "POST /search": ["status": 500, "hold": true, "body": ["error": oldMessage]],
        ])
        begin(.newConfigure)
        _ = try await control(second, path: "fixture-config", session: session, routes: [
            "POST /search": ["status": 500, "body": ["error": newMessage]],
        ])
        let oldAPI = try api(first), newAPI = try api(second)
        let mounted = try await mount(oldAPI)
        let oldContext = try XCTUnwrap(mounted.store.apiContext)
        var contexts = [oldContext]
        do {
            begin(.type)
            try DesktopAccessibilityDriver.type("Fictional old query", into: "library-search-input", in: mounted.host)
            begin(.submitEnabled)
            try await wait { try self.fact(
                DesktopAccessibilityDriver.element("library-search-submit", in: mounted.host).isAccessibilityEnabled(),
                .submitEnabled
            ) }
            begin(.press)
            try DesktopAccessibilityDriver.press("library-search-submit", in: mounted.host)
            begin(.oldRequest)
            try await wait {
                let observed = try await self.control(first, path: "fixture-context-status", session: session)
                self.lastRequestCount = observed.count
                return self.fact(observed.count == 1, .countMatches)
            }
            begin(.replaceContext)
            mounted.store.api = newAPI
            let newContext = try XCTUnwrap(mounted.store.apiContext)
            contexts.append(newContext)
            XCTAssertFalse(oldContext.isCurrent)
            XCTAssertTrue(newContext.isCurrent)
            begin(.resetInput)
            try await wait {
                self.fact(
                    (try? DesktopAccessibilityDriver.element("library-search-input", in: mounted.host).accessibilityTextValue()) == "",
                    .inputReset
                )
            }
            begin(.releaseOld)
            _ = try await control(first, path: "fixture-release", session: session)
            begin(.drainOld)
            await oldContext.drain()
            XCTAssertFalse(try DesktopAccessibilityDriver.contains(oldMessage, in: mounted.host))
            XCTAssertFalse(try containsMessage(fallback, in: mounted), "The retired library's failure is never shown")
            let beforeCurrentSearch = try await control(second, path: "fixture-context-status", session: session)
            XCTAssertTrue(beforeCurrentSearch.isEmpty, "Replacing the context cannot submit the previous query")
            begin(.currentType)
            try DesktopAccessibilityDriver.type("Fictional current query", into: "library-search-input", in: mounted.host)
            begin(.submitEnabled)
            try await wait { try self.fact(
                DesktopAccessibilityDriver.element("library-search-submit", in: mounted.host).isAccessibilityEnabled(),
                .submitEnabled
            ) }
            begin(.currentPress)
            try DesktopAccessibilityDriver.press("library-search-submit", in: mounted.host)
            begin(.currentOutcome)
            try await wait { self.fact((try? self.containsMessage(fallback, in: mounted)) == true, .messagePresent) }
            begin(.verify)
            XCTAssertFalse(try DesktopAccessibilityDriver.contains(oldMessage, in: mounted.host))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains(newMessage, in: mounted.host))
            XCTAssertTrue(mounted.store.apiContext === newContext && newContext.isCurrent)
            let oldRequests = try await control(first, path: "fixture-context-status", session: session)
            let newRequests = try await control(second, path: "fixture-context-status", session: session)
            XCTAssertEqual(oldRequests.count, 1)
            XCTAssertEqual(newRequests.count, 1)
            XCTAssertEqual(newRequests.first?["method"] as? String, "POST")
            XCTAssertEqual(newRequests.first?["path"] as? String, "/search")
            XCTAssertEqual((newRequests.first?["body"] as? [String: Any])?["text"] as? String, "Fictional current query")
        } catch {
            recordFailure(error)
            let original = error
            do { _ = try await control(first, path: "fixture-release", session: session) }
            catch { XCTFail("The owned held Search response could not be released") }
            do { try await close(mounted, contexts: contexts, apis: [oldAPI, newAPI]) }
            catch { XCTFail("The owned Search replacement fixture did not finish cleanup") }
            throw original
        }
        try await close(mounted, contexts: contexts, apis: [oldAPI, newAPI])
        begin(.completed)
    }
}
