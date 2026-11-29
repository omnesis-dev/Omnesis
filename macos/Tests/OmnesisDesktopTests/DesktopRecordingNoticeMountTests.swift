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
    private enum Phase: String { case storageRead, reviewRead, notice, cleanup, restoreFlow, geometry }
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

    /// Synthetic bridge replies drive the actual flow; no encrypted archive is applied by this UI test.
    func testVerifiedRestoreResultOwnsRecordingReviewAndKeepsItsActualControlsVisible() async throws {
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let fixture = try await ScriptedAgentFixture.start(scriptName: "api-context-fixture.mjs")
            defer { fixture.stop() }
            let session = URLSession(configuration: .ephemeral)
            defer { session.invalidateAndCancel() }
            _ = try await control(fixture, path: "fixture-config", session: session, routes: [
                "GET /admin/recordings/restore-review": ["body": [
                    "reviewRequired": true, "hasPendingChunks": true, "keepAudioDays": 7,
                    "transcriberAssignment": NSNull(), "speakers": "off", "version": String(repeating: "a", count: 64),
                ]],
            ])
            let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
                "url": fixture.url.absoluteString, "token": "gui-fixture-token",
            ]))
            let store = DesktopStore(startRuntime: false, monitorPrerequisites: false)
            store.state = DesktopState(phase: .ready, mode: "home", connection: connection, encrypted: true)
            let api = try DesktopAPI(connection: connection)
            store.api = api
            let context = try XCTUnwrap(store.apiContext)
            let epoch = store.apiContextEpoch
            let commands = VerifiedRestoreCommands(connection: connection)
            let flow = DesktopRestoreBackupFlow(request: commands.request)
            let selectedURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("omnesis-restore-layout-" + UUID().uuidString + ".tar")
            let selectedFile = try PrivateSaveFile(url: selectedURL)
            try selectedFile.append(Data("inert restore layout fixture".utf8))
            try selectedFile.finish()
            defer { try? FileManager.default.removeItem(at: selectedURL) }
            let selected = try DesktopRestoreFileSelection.read(URL(fileURLWithPath: DesktopCanonicalPath.resolve(selectedURL.path)))
            commands.bytes = selected.bytes
            let suite = "dev.omnesis.verified-restore-layout." + UUID().uuidString
            let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            let hosting = NSHostingView(rootView: DesktopRestoreBackupView(flow: flow).environment(store)
                .buttonStyle(DesktopButtonStyle()).omnesisTheme().defaultAppStorage(defaults)
                .environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark))
            hosting.sizingOptions = []
            hosting.autoresizingMask = [.width, .height]
            hosting.frame = NSRect(x: 0, y: 0, width: 680, height: 650)
            let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.appearance = NSAppearance(named: appearance)
            hosting.appearance = NSAppearance(named: appearance)
            @MainActor func close() async throws {
                window.orderOut(nil)
                window.contentView = nil
                window.close()
                var failure: Error?
                do {
                    try await wait(.cleanup) { !flow.busy && !flow.cancelling }
                    await flow.cancel()
                    try await wait(.cleanup) { !flow.busy && !flow.cancelling }
                } catch { failure = error }
                store.api = nil
                await context.drain()
                api.session.invalidateAndCancel()
                do { try await wait(.cleanup) { await self.tasks(api.session).isEmpty } }
                catch { if failure == nil { failure = error } }
                if let failure { throw failure }
            }
            do {
                flow.begin()
                try await wait(.restoreFlow) { !flow.busy }
                XCTAssertNil(flow.error)
                XCTAssertNotNil(flow.slot)
                flow.select(selected)
                try await wait(.restoreFlow) { !flow.busy }
                XCTAssertNil(flow.error)
                XCTAssertNotNil(flow.preview?.confirmation)
                flow.confirmReplacement = true
                XCTAssertTrue(flow.canApply)
                flow.apply()
                try await wait(.restoreFlow) { !flow.busy }
                XCTAssertNil(flow.error)
                XCTAssertEqual(flow.outcome?.status, .committed)
                XCTAssertFalse(flow.startupVerified)
                flow.startAndVerify()
                try await wait(.restoreFlow) { !flow.busy }
                XCTAssertNil(flow.error)
                XCTAssertTrue(flow.startupVerified)
                XCTAssertEqual(flow.status?.status, .complete)
                XCTAssertEqual(commands.calls, [
                    "restoreStatus",
                    "restorePrepareImport",
                    "restoreImport",
                    "restorePreview",
                    "restoreApply",
                    "restoreStatus",
                    "connect",
                    "restoreStatus",
                ])
                XCTAssertNotEqual(store.state.mode, "joined")
                window.contentView = hosting
                window.setContentSize(NSSize(width: 680, height: 650))
                window.makeKeyAndOrderFront(nil)
                try await DesktopAccessibilityDriver.materializeOwnedApplication()
                try await wait(.reviewRead) {
                    try await self.requests(fixture, session: session)
                        .contains { $0["path"] as? String == "/admin/recordings/restore-review" }
                }
                try await wait(.notice) {
                    (try? DesktopAccessibilityDriver.element("recording-review-notice", in: hosting)) != nil
                }
                let scrolls = self.restoreDescendants(hosting).compactMap { $0 as? NSScrollView }
                XCTAssertEqual(scrolls.count, 1)
                let scroll = try XCTUnwrap(scrolls.first)
                var priorSheet: NSRect?, priorClip: NSRect?, priorDocument: NSRect?, stable = 0
                try await wait(.geometry) {
                    guard let document = scroll.documentView, scroll.contentView.bounds.height > 0 else { return false }
                    if priorSheet == window.frame, priorClip == scroll.contentView.bounds, priorDocument == document.bounds { stable += 1 }
                    else { stable = 0 }
                    priorSheet = window.frame
                    priorClip = scroll.contentView.bounds
                    priorDocument = document.bounds
                    return stable >= 3
                }
                let screen = try XCTUnwrap(window.screen)
                // AppKit fits the window to a short display, so the requested height is capped by the screen.
                let available = window.contentRect(forFrameRect: screen.visibleFrame).height
                XCTAssertEqual(hosting.bounds.size, NSSize(width: 680, height: min(650, available)))
                self.restoreContains(window.frame, in: screen.visibleFrame, pixel: 1 / window.backingScaleFactor)
                let clip = window.convertToScreen(scroll.contentView.convert(scroll.contentView.bounds, to: nil))
                let pixel = 1 / window.backingScaleFactor
                for message in [
                    "Your backup is restored",
                    "The library has passed its startup and encryption checks. Review Sources and resume only the connections you want to collect from.",
                    "Your model connections are kept. Choose which models may use your restored information in Settings.",
                    "Restored recordings are paused",
                    "Review audio retention, transcription, and speaker processing in the web portal before resuming. Completed recordings remain available.",
                    "Automatic deletion stays paused until you review storage and retention choices.",
                ] {
                    let text = try XCTUnwrap(DesktopAccessibilityDriver.elements(in: hosting).first {
                        ($0.accessibilityTextValue() ?? $0.accessibilityLabel()) == message && $0.accessibilityFrame().height > 0
                    }, "The full production restore-result copy must be accessible")
                    self.restoreContains(text.accessibilityFrame(), in: clip, pixel: pixel)
                }
                var modelsFrame: NSRect?
                for title in ["Review models", "Review storage and retention", "Open review in web portal", "Check again"] {
                    let matches = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                        $0.accessibilityRole() == .button && $0.hasAccessibleName(title)
                    }
                    XCTAssertEqual(matches.count, 1)
                    let button = try XCTUnwrap(matches.first)
                    XCTAssertTrue(button.isAccessibilityEnabled())
                    self.restoreContains(button.accessibilityFrame(), in: clip, pixel: pixel)
                    if title == "Review models" { modelsFrame = button.accessibilityFrame() }
                }
                let recordingFrame = try DesktopAccessibilityDriver.element("recording-review-notice", in: hosting).accessibilityFrame()
                self.restoreContains(recordingFrame, in: clip, pixel: pixel)
                XCTAssertLessThanOrEqual(
                    recordingFrame.maxY,
                    try XCTUnwrap(modelsFrame).minY + pixel,
                    "The full Models action must appear above the full recording-notice heading in screen coordinates"
                )
                XCTAssertTrue(try DesktopAccessibilityDriver.contains("Restore a backup", in: hosting))
                let closes = try DesktopAccessibilityDriver.elements(in: hosting).filter {
                    $0.accessibilityRole() == .button && $0.hasAccessibleName("Close")
                }
                XCTAssertEqual(closes.count, 1)
                try self.restoreContains(XCTUnwrap(closes.first).accessibilityFrame(), in: window.frame, pixel: pixel)
                XCTAssertTrue(store.apiContext === context && context.isCurrent)
                XCTAssertEqual(store.apiContextEpoch, epoch)
                XCTAssertNil(store.failure)
                XCTAssertFalse(flow.busy)
                let seen = try await requests(fixture, session: session)
                XCTAssertEqual(Set(seen.compactMap { $0["path"] as? String }), ["/admin/recordings/restore-review"])
                XCTAssertTrue(seen.allSatisfy { $0["method"] as? String == "GET" })
                let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
                try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
                XCTAssertEqual(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]), appearance)
                try await DesktopSnapshotRenderer.captureOwnedWindow(
                    window, output: output,
                    name: "verified-restore-recording-scope", appearance: appearance, requireActive: true
                )
            } catch {
                let original = error
                do { try await close() } catch { XCTFail("The owned verified-restore fixture did not finish cleanup") }
                throw original
            }
            try await close()
        }
    }

    private func restoreDescendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { restoreDescendants($0) }
    }

    private func restoreContains(
        _ frame: NSRect,
        in viewport: NSRect,
        pixel: CGFloat,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        XCTAssertTrue([
            frame.minX,
            frame.minY,
            frame.width,
            frame.height,
            viewport.minX,
            viewport.minY,
            viewport.width,
            viewport.height,
        ].allSatisfy(\.isFinite), file: file, line: line)
        XCTAssertGreaterThan(frame.width, 0, file: file, line: line)
        XCTAssertGreaterThan(frame.height, 0, file: file, line: line)
        XCTAssertTrue(
            viewport.insetBy(dx: -pixel, dy: -pixel).contains(frame),
            "Actual frame \(frame) must fit viewport \(viewport)",
            file: file,
            line: line
        )
    }

    @MainActor private final class VerifiedRestoreCommands {
        let connection: DesktopConnection
        var bytes: Int64 = 0
        var calls: [String] = []
        private var applied = false
        private var connected = false
        private let importID = "9e22bbda-d333-41bf-bc7e-17ebf3c45a0a"
        init(connection: DesktopConnection) {
            self.connection = connection
        }

        func request(_ command: String, params: [String: BridgeValue]) async throws -> BridgeValue {
            calls.append(command)
            let body: [String: Any]
            switch command {
            case "restoreStatus": body = [
                    "kind": "desktopRestoreStatus",
                    "status": connected ? "complete" : applied ? "pending" : "idle",
                    "canRecover": applied,
                    "recoveryCopyRetained": applied,
                ]
            case "restorePrepareImport": body = ["kind": "desktopRestoreImport", "importId": importID, "maxBytes": 1_048_576]
            case "restoreImport":
                guard params["importId"] == .string(importID), params["selection"] != nil else { throw ControlFailure.refused }
                body = ["kind": "desktopRestoreImport", "importId": importID, "imported": true, "bytes": bytes]
            case "restorePreview":
                body = [
                    "kind": "desktopRestorePreview",
                    "importId": importID,
                    "status": "ready",
                    "needsRecoveryCode": false,
                    "hasRecoveryEnvelope": true,
                    "protection": "encrypted-payloads",
                    "confirmationId": String(
                        repeating: "a",
                        count: 64
                    ),
                    "willCreateRecoveryCopy": true,
                    "willPauseModelRoles": true,
                    "willPauseAutomaticDeletion": true,
                    "summary": ["documents": 3, "sources": 1],
                ]
            case "restoreApply":
                guard params["confirmationId"] == .string(String(repeating: "a", count: 64)) else { throw ControlFailure.refused }
                applied = true
                body = [
                    "kind": "desktopRestoreResult",
                    "status": "committed",
                    "modelRolesPaused": true,
                    "automaticDeletionPaused": true,
                    "runtimeStopped": true,
                    "recoveryCopyRetained": true,
                    "sourcesPaused": 1,
                    "watchesPaused": 0,
                ]
            case "connect":
                guard applied else { throw ControlFailure.refused }
                connected = true
                return try JSONDecoder().decode(BridgeValue.self, from: JSONEncoder().encode(
                    DesktopState(phase: .ready, mode: "home", connection: connection, encrypted: true)
                ))
            default: throw ControlFailure.refused
            }
            return try JSONDecoder().decode(BridgeValue.self, from: JSONSerialization.data(withJSONObject: body))
        }
    }
}
