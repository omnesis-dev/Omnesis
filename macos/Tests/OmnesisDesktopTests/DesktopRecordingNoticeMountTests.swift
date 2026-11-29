// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Mounts the real Storage Form with the notice's ordinary initially-hidden state.
@MainActor
final class DesktopRecordingNoticeMountTests: XCTestCase {
    private enum Phase: String { case storageRead, reviewRead, notice, cleanup }
    private struct Deadline: Error { let phase: Phase }
    private enum ControlFailure: Error { case refused }

    private func wait(_ phase: Phase, _ condition: @MainActor () async throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            let ready = try await condition()
            guard ContinuousClock.now < deadline else { throw Deadline(phase: phase) }
            if ready { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw Deadline(phase: phase)
    }

    private func control(
        _ fixture: ScriptedAgentFixture,
        path: String,
        session: URLSession,
        routes: [String: Any]? = nil
    ) async throws
        -> [String: Any] {
        var request = URLRequest(url: fixture.url.appendingPathComponent(path))
        request.timeoutInterval = 3
        request.setValue("Bearer gui-fixture-token", forHTTPHeaderField: "Authorization")
        if let routes {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: ["routes": routes])
        }
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw ControlFailure.refused }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func requests(_ fixture: ScriptedAgentFixture, session: URLSession) async throws -> [[String: Any]] {
        let status = try await control(fixture, path: "fixture-context-status", session: session)
        return try XCTUnwrap(status["requests"] as? [[String: Any]])
    }

    private func tasks(_ session: URLSession) async -> [URLSessionTask] {
        await withCheckedContinuation { continuation in
            session.getAllTasks { continuation.resume(returning: $0) }
        }
    }

    func testOrdinaryStorageColdMountChecksRecordingReviewAndShowsRequiredNotice() async throws {
        let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
        defer { fixture.stop() }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3
        config.timeoutIntervalForResource = 3
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        _ = try await control(fixture, path: "fixture-config", session: session, routes: [
            "GET /admin/storage": ["body": [
                "pressure": ["state": "normal"], "policy": [:], "cleanupJobs": [], "retention": [],
            ]],
            "GET /admin/recordings/restore-review": ["body": [
                "reviewRequired": true, "hasPendingChunks": true, "keepAudioDays": 7,
                "transcriberAssignment": NSNull(), "speakers": "off", "version": String(repeating: "a", count: 64),
            ]],
        ])
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
        store.state = DesktopState(phase: .ready, mode: "joined", connection: connection, encrypted: true)
        let api = try DesktopAPI(connection: connection)
        store.api = api
        let context = try XCTUnwrap(store.apiContext)
        let epoch = store.apiContextEpoch
        let hosting = NSHostingView(rootView: DesktopStorageView(context: context).environment(store).frame(width: 640, height: 500))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 640, height: 500),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        @MainActor func close() async throws {
            window.orderOut(nil)
            window.contentView = nil
            window.close()
            store.api = nil
            await context.drain()
            api.session.invalidateAndCancel()
            try await wait(.cleanup) { await self.tasks(api.session).isEmpty }
        }
        var phase = Phase.storageRead
        var lastRequests: [[String: Any]]?
        do {
            XCTAssertTrue(window.contentView === hosting)
            XCTAssertTrue(hosting.window === window)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait(.storageRead) {
                let seen = try await self.requests(fixture, session: session)
                lastRequests = seen
                return seen.contains { $0["path"] as? String == "/admin/storage" }
            }
            phase = .reviewRead
            try await wait(.reviewRead) {
                let seen = try await self.requests(fixture, session: session)
                lastRequests = seen
                return seen.contains { $0["path"] as? String == "/admin/recordings/restore-review" }
            }
            phase = .notice
            try await wait(.notice) {
                (try? DesktopAccessibilityDriver.element("recording-review-notice", in: hosting)) != nil
            }
            let notice = try DesktopAccessibilityDriver.element("recording-review-notice", in: hosting)
            XCTAssertEqual(notice.accessibilityTextValue() ?? notice.accessibilityLabel(), "Restored recordings are paused")
            XCTAssertTrue(try DesktopAccessibilityDriver.contains(
                "Review audio retention, transcription, and speaker processing in the web portal before resuming. Completed recordings remain available.",
                in: hosting
            ))
            XCTAssertTrue(try DesktopAccessibilityDriver.element("recording-review-check", in: hosting).isAccessibilityEnabled())
            XCTAssertTrue(try DesktopAccessibilityDriver.element("recording-review-portal", in: hosting).isAccessibilityEnabled())
            XCTAssertTrue(store.apiContext === context && context.isCurrent)
            XCTAssertEqual(store.apiContextEpoch, epoch)
            XCTAssertNil(store.failure)
            let seen = try await requests(fixture, session: session)
            lastRequests = seen
            XCTAssertEqual(Set(seen.compactMap { $0["path"] as? String }), ["/admin/storage", "/admin/recordings/restore-review"])
            XCTAssertTrue(
                seen.allSatisfy { $0["method"] as? String == "GET" },
                "Reading required review cannot acknowledge it, resume processing or mutate storage"
            )
        } catch {
            let original = error
            let current = store.apiContext === context && context.isCurrent
            let unchangedEpoch = store.apiContextEpoch == epoch
            let ownedContent = window.contentView === hosting && hosting.window === window
            let observed = lastRequests
            var facts: [String: Any] = [
                "phase": phase.rawValue, "requestLogAvailable": observed != nil,
                "requestObservation": "cached-last-successful-control-read-not-atomic-with-failure",
                "contextCurrent": current, "contextEpochUnchanged": unchangedEpoch, "ownedContent": ownedContent,
            ]
            if let seen = observed {
                facts["storageReadSeen"] = seen.contains { $0["path"] as? String == "/admin/storage" }
                facts["reviewReadSeen"] = seen.contains { $0["path"] as? String == "/admin/recordings/restore-review" }
            } else {
                facts["storageReadSeen"] = NSNull()
                facts["reviewReadSeen"] = NSNull()
            }
            let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
            try? FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            if let data = try? JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys]) {
                try? data.write(to: output.appendingPathComponent("recording-notice-cold-mount-failure.txt"))
            }
            do { try await close() } catch { XCTFail("The owned recording-notice fixture did not finish API cleanup") }
            throw original
        }
        try await close()
    }
}
