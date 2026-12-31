// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import CryptoKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Installed replacements finish on launch. Recovery actions remain available when attention is needed.
@MainActor
final class DesktopUpdateStepTests: XCTestCase {
    private let token = String(repeating: "a", count: 64)

    func testInstalledReplacementsAutomaticallyVerifyAndApplyOnceWhileStartupIsHeld() async throws {
        for target in ["1.2.2", "1.2.3"] {
            try await withRuntime { fixture in
                XCTAssertTrue(fixture.store.commandAutomatically("status"))
                try fixture.reply(to: await fixture.request("status"), result: fixture.heldState)
                let status = try await fixture.request("updateStatus")
                XCTAssertTrue(fixture.store.checkingHeldUpdate)
                let replacement: [String: Any] = [
                    "kind": "desktopUpdate", "phase": "application-replaced", "currentVersion": "1.2.2",
                    "targetVersion": target, "message": "Replacement.",
                ]
                try fixture.reply(to: status, result: replacement)
                let apply = try await fixture.request("updateApplyCurrent")
                XCTAssertTrue(fixture.store.applyingReplacement)
                try await self.render(DesktopOnboardingView().environment(fixture.store), "update-held-\(target)") { view in
                    XCTAssertEqual(try self.title(in: view), "Finishing update…")
                    XCTAssertEqual(try self.buttons(in: view), ["Cancel"])
                    XCTAssertNil(try? DesktopAccessibilityDriver.element("update-primary", in: view))
                }
                try fixture.reply(to: apply, error: "Couldn’t verify this app.")
                try fixture.reply(to: await fixture.request("updateStatus", index: 1), result: replacement)
                XCTAssertFalse(fixture.store.busy)
                try fixture.publish(["event": "state", "state": fixture.heldState])
                XCTAssertTrue(fixture.store.commandAutomatically("status"))
                try fixture.reply(to: await fixture.request("status", index: 1), result: fixture.heldState)
                XCTAssertFalse(fixture.store.busy, "Status polling must not repeat a failed handoff")
                try await self.render(DesktopOnboardingView().environment(fixture.store), "update-retry-\(target)") { view in
                    XCTAssertEqual(try self.title(in: view), "Finish updating Omnesis")
                    XCTAssertTrue(try DesktopAccessibilityDriver.contains("Couldn’t verify this app.", in: view))
                    XCTAssertEqual(try self.buttons(in: view), ["Try Again"])
                }
            }
        }
    }

    func testARestoreAsksWhatBecameOfItBeforeTheUpdateCheck() async throws {
        try await withRuntime { fixture in
            let restore = DesktopRestoreBackupFlow(of: fixture.store)
            fixture.store.activeRestore = restore
            XCTAssertTrue(fixture.store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status"), result: fixture.heldState)
            restore.refreshRecovery()
            try fixture.reply(to: await fixture.request("restoreStatus"), result: [
                "kind": "desktopRestoreStatus", "status": "idle", "canRecover": false, "recoveryCopyRetained": false,
            ])
            try await fixture.waitUntil { !restore.busy }
            XCTAssertNil(restore.error)
            XCTAssertEqual(restore.status?.status, .idle)
            XCTAssertFalse(try fixture.requests().contains { $0["command"] as? String == "updateStatus" })

            fixture.store.activeRestore = nil
            XCTAssertTrue(fixture.store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status", index: 1), result: fixture.heldState)
            _ = try await fixture.request("updateStatus")
        }
    }

    func testFailedManualSwitchReadsTheRecoveryActionAndKeepsTheFailure() async throws {
        try await withRuntime { fixture in
            XCTAssertTrue(fixture.store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status"), result: fixture.heldState)
            try fixture.reply(to: await fixture.request("updateStatus"), result: [
                "kind": "desktopUpdate", "phase": "verified", "currentVersion": "1.2.2",
                "targetVersion": "1.2.3", "message": "Verified.", "confirmationId": self.token,
            ])
            fixture.store.command("updateApply", params: ["confirmationId": .string(self.token)])
            try fixture.reply(to: await fixture.request("updateApply"), error: "Switch failed.")
            try fixture.reply(to: await fixture.request("updateStatus", index: 1), result: [
                "kind": "desktopUpdate", "phase": "recovery-required", "currentVersion": "1.2.2",
                "targetVersion": "1.2.3", "message": "Recovery required.", "confirmationId": self.token,
            ])
            XCTAssertEqual(fixture.store.update?.phase, .recoveryRequired)
            XCTAssertEqual(fixture.store.failure, "Switch failed.")
            XCTAssertFalse(fixture.store.busy)
        }
    }

    func testJoinedReplacementRefreshesLibraryImmediatelyAfterSwitch() async throws {
        try await withRuntime { fixture in
            XCTAssertTrue(fixture.store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status"), result: ["phase": "waiting", "pending": "update"])
            try fixture.reply(to: await fixture.request("updateStatus"), result: [
                "kind": "desktopUpdate", "phase": "application-replaced", "currentVersion": "1.2.2",
                "targetVersion": "1.2.3", "message": "Replacement.",
            ])
            try fixture.reply(to: await fixture.request("updateApplyCurrent"), result: [
                "kind": "desktopUpdate", "phase": "complete", "currentVersion": "1.2.3", "message": "Updated.",
            ])
            XCTAssertTrue(fixture.store.checkingHeldUpdate)
            try fixture.reply(to: await fixture.request("status", index: 1), result: ["phase": "waiting", "mode": "joined"])
            XCTAssertFalse(fixture.store.checkingHeldUpdate)
            XCTAssertFalse(fixture.store.busy)
        }
    }

    func testReadingUpdatesInSettingsDoesNotStartAReplacement() async throws {
        try await withRuntime { fixture in
            fixture.store.command("updateStatus")
            try fixture.reply(to: await fixture.request("updateStatus"), result: [
                "kind": "desktopUpdate", "phase": "application-replaced", "currentVersion": "1.2.2",
                "targetVersion": "1.2.3", "message": "Replacement.",
            ])
            XCTAssertFalse(fixture.store.busy)
            XCTAssertFalse(fixture.store.applyingReplacement)
        }
    }

    func testAnOlderAppSaysWhyAndOffersOnlyWhereToGetANewerOne() async throws {
        try await withRuntime { fixture in
            XCTAssertTrue(fixture.store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status"), result: fixture.heldState)
            let message = "The Omnesis in Applications is older than the version your library uses. Install that version or a newer one to keep using your library."
            try fixture.reply(to: await fixture.request("updateStatus"), result: [
                "kind": "desktopUpdate", "phase": "application-older", "currentVersion": "1.2.2",
                "targetVersion": "1.2.1", "message": message,
            ])
            XCTAssertNil(fixture.store.failure, "An older app is an explained status, not an operation failure")
            try await self.render(DesktopOnboardingView().environment(fixture.store), "update-older") { view in
                XCTAssertEqual(try self.title(in: view), "This Omnesis is older than your library")
                let detail = try DesktopAccessibilityDriver.element("onboarding-page-subtitle", in: view)
                XCTAssertEqual(detail.accessibilityTextValue() ?? detail.accessibilityLabel(), message)
                XCTAssertEqual(try self.buttons(in: view), ["Get Omnesis"])
            }
        }
    }

    func testBeforeItsStatusArrivesAHeldLibraryStillOffersAReview() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        try await render(DesktopOnboardingView().environment(store), "update-held-unknown") { view in
            XCTAssertEqual(try self.title(in: view), "Omnesis is finishing an update")
            XCTAssertEqual(try self.buttons(in: view), ["Review Update"])
        }
    }

    func testFailedStatusOffersRetryWithoutRepeatingTheLibraryBanner() async throws {
        let store = try store(#"{"phase":"ready","mode":"home","encrypted":true,"connection":{"url":"https://localhost:18601","token":"fixture-only"}}"#)
        store.failure = "The background service is unavailable."
        try await render(NavigationStack { DesktopUpdatesView(loadStatus: false) }.environment(store), "update-unavailable") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Update status unavailable", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Looking for updates", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("The background service is unavailable.", in: view))
            XCTAssertEqual(try self.buttons(in: view), ["Try Again"])
        }
    }

    func testSettingsOffersAReleaseAsOneUpdateButtonAndNoSecondCard() async throws {
        let store = try store(#"{"phase":"ready","mode":"home","encrypted":true}"#)
        store.update = try update(
            #"{"phase":"available","currentVersion":"1.0.0","targetVersion":"1.1.0","message":"A new version.","confirmationId":"\#(token)"}"#
        )
        try await render(NavigationStack { DesktopUpdatesView(loadStatus: false) }.environment(store), "update-available") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis 1.1.0 is available", in: view))
            XCTAssertEqual(try self.buttons(in: view), ["Update to 1.1.0"])
        }
    }

    func testSettingsCanRetryAnInstalledReplacement() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        store.update = try update(#"{"phase":"application-replaced","currentVersion":"1.2.2","targetVersion":"1.2.3","message":"Updated."}"#)
        try await render(NavigationStack { DesktopUpdatesView(loadStatus: false) }.environment(store), "update-settings-held") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Finish updating Omnesis", in: view))
            XCTAssertEqual(try self.buttons(in: view), ["Try Again"])
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("A newer copy", in: view))
        }
    }

    func testAHeldUpdateCanBeCancelledWhilePreparingWithoutOfferingAnotherApplyButton() async throws {
        try await withRuntime { fixture in
            fixture.store.update = try self.update(#"{"phase":"application-replaced","currentVersion":"1.2.2","targetVersion":"1.2.3","message":"Updated."}"#)
            fixture.store.command("updateApplyCurrent")
            _ = try await fixture.request("updateApplyCurrent")
            fixture.store.updateProgress = DesktopUpdateProgress(["stage": .string("prepare")])
            XCTAssertTrue(fixture.store.busy)
            try await self.render(DesktopOnboardingView().environment(fixture.store), "update-held-preparing") { view in
                XCTAssertNil(try? DesktopAccessibilityDriver.element("update-primary", in: view))
                let cancel = try DesktopAccessibilityDriver.element("update-cancel", in: view)
                XCTAssertTrue(cancel.isAccessibilityEnabled(), "The recovery page must not disable its cancellation action")
                XCTAssertTrue(cancel.accessibilityPerformPress())
            }
            _ = try await fixture.request("cancel", index: 1)
            XCTAssertEqual(try fixture.requests().filter { $0["command"] as? String == "cancel" }.count, 2,
                           "The actual bridge receives one cancellation from each appearance")
        }
    }

    func testARecoveryFailureRemainsVisibleBeforeAnyUpdateActionIsAvailable() async throws {
        let store = try store(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        store.failure = "Omnesis could not check the update. Open Updates to try again."
        try await render(DesktopOnboardingView().environment(store), "update-held-status-error") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis could not check the update. Open Updates to try again.", in: view))
            XCTAssertNotNil(try? DesktopAccessibilityDriver.element("background-review-recovery", in: view))
        }
        store.update = try update(#"{"phase":"application-older","currentVersion":"1.2.2","targetVersion":"1.2.1","message":"Use the newer app to continue."}"#)
        try await render(DesktopOnboardingView().environment(store), "update-held-older-error") { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Omnesis could not check the update. Open Updates to try again.", in: view))
        }
    }

    func testFailedStatusRetriesOnPollsWithABoundAndResetsWhenTheControlOrInstallationChanges() async throws {
        try await withRuntime { fixture in
            XCTAssertTrue(fixture.store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status"), result: fixture.heldState)
            for attempt in 0 ..< 3 {
                let request = try await fixture.request("updateStatus", index: attempt)
                try fixture.reply(to: request, error: "Omnesis could not check the update. Try again shortly.")
                XCTAssertFalse(fixture.store.busy, "A failed status reply must not immediately submit itself again")
                try fixture.publish(["event": "state", "state": fixture.heldState])
                XCTAssertFalse(fixture.store.busy, "Unsolicited events cannot spend the retry budget")
                XCTAssertTrue(fixture.store.commandAutomatically("status"))
                try fixture.reply(to: await fixture.request("status", index: attempt + 1), result: fixture.heldState)
                XCTAssertEqual(fixture.store.busy, attempt < 2, "Only the next ordinary poll can request a bounded retry")
            }
            XCTAssertEqual(try fixture.requests().filter { $0["command"] as? String == "updateStatus" }.count, 3)

            _ = try fixture.bridge.send("fixtureExit")
            try await fixture.waitUntil { fixture.bridge.lastTermination != nil }
            try await fixture.bridge.disconnectAndJoin()
            try await fixture.bridge.start()
            XCTAssertTrue(fixture.store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status", index: 4), result: fixture.heldState)
            let fresh = try await fixture.request("updateStatus", index: 3)
            let projection: [String: Any] = [
                "kind": "desktopUpdate", "phase": "application-replaced", "currentVersion": "1.2.2",
                "targetVersion": "1.2.3", "message": "The update is ready to finish.",
            ]
            try fixture.reply(to: fresh, result: projection)
            XCTAssertEqual(fixture.store.update?.phase, .applicationReplaced)
            // An unexpected control exit still needs attention. Observing the replacement
            // again must not override that error or switch before the person retries.
            XCTAssertNotNil(fixture.store.failure)
            XCTAssertFalse(fixture.store.busy)
            fixture.store.command("updateApplyCurrent")
            try fixture.reply(to: await fixture.request("updateApplyCurrent"), error: "Update interrupted.")
            try fixture.reply(to: await fixture.request("updateStatus", index: 4), result: projection)

            fixture.store.updateProgress = DesktopUpdateProgress(["stage": .string("prepare")])
            let waiting = fixture.heldState.filter { $0.key != "installationId" }
            try fixture.publish(["event": "state", "state": waiting])
            XCTAssertEqual(fixture.store.update?.phase, .applicationReplaced,
                           "An unready projection can omit identity without retiring its own update")
            XCTAssertEqual(fixture.store.updateProgress?.stage, .prepare)

            let replacement = fixture.heldState.merging(["installationId": "desktop-0000000000000002"]) { $1 }
            try fixture.publish(["event": "state", "state": replacement])
            XCTAssertNil(fixture.store.update, "Another installation cannot inherit the old update projection")
            let next = try await fixture.request("updateStatus", index: 5)
            try fixture.reply(to: next, result: projection)
            XCTAssertEqual(fixture.store.update?.phase, .applicationReplaced)
        }
    }

    func testRecoveredStateClearsOnlyItsOwnError() async throws {
        for other in [nil, "Another failure."] {
            try await withRuntime { fixture in
                try fixture.publish(["event": "state", "state": ["phase": "error", "message": "Unlock the keychain."]])
                XCTAssertEqual(fixture.store.failure, "Unlock the keychain.")
                if let other { fixture.store.failure = other }
                try fixture.publish(["event": "state", "state": fixture.heldState])
                XCTAssertEqual(fixture.store.failure, other)
            }
        }
    }

    func testASuccessfulStatusRetryClearsOnlyItsOwnEarlierFailure() async throws {
        for laterFailure in [nil, "A different operation could not finish. Try it again."] {
            try await withRuntime { fixture in
                XCTAssertTrue(fixture.store.commandAutomatically("status"))
                try fixture.reply(to: await fixture.request("status"), result: fixture.heldState)
                let failed = try await fixture.request("updateStatus")
                let message = "Omnesis could not check the update. Try again shortly."
                try fixture.reply(to: failed, error: message)
                XCTAssertEqual(fixture.store.failure, message)
                if let laterFailure { fixture.store.failure = laterFailure }
                XCTAssertTrue(fixture.store.commandAutomatically("status"))
                try fixture.reply(to: await fixture.request("status", index: 1), result: fixture.heldState)
                let retried = try await fixture.request("updateStatus", index: 1)
                try fixture.reply(to: retried, result: [
                    "kind": "desktopUpdate", "phase": "application-replaced", "currentVersion": "1.2.2",
                    "targetVersion": "1.2.3", "message": "The update is ready to finish.",
                ])
                XCTAssertEqual(fixture.store.failure, laterFailure)
            }
        }
    }

    // MARK: Fixtures

    private func store(_ json: String) throws -> DesktopStore {
        let result = DesktopStore(startRuntime: false)
        result.state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
        return result
    }

    private func update(_ fields: String) throws -> DesktopUpdatePresentation {
        let json = #"{"kind":"desktopUpdate","# + fields.dropFirst()
        return try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
    }

    private func title(in view: NSView) throws -> String? {
        let title = try DesktopAccessibilityDriver.element("onboarding-page-title", in: view)
        return title.accessibilityTextValue() ?? title.accessibilityLabel()
    }

    private func buttons(in view: NSView) throws -> [String] {
        try DesktopAccessibilityDriver.elements(in: view).filter { $0.accessibilityRole() == .button }
            .compactMap { $0.accessibilityTextValue() ?? $0.accessibilityLabel() }
    }

    private func render(_ view: some View, _ name: String, validate: @escaping (NSView) throws -> Void) async throws {
        try await DesktopSnapshotRenderer.render(view, name: name, size: CGSize(width: 860, height: 600), validate: validate)
    }

    private func withRuntime(_ body: @MainActor (UpdateStepRuntimeFixture) async throws -> Void) async throws {
        let fixture = try UpdateStepRuntimeFixture()
        var bodyError: Error?
        do {
            try await fixture.bridge.start()
            try await body(fixture)
        } catch { bodyError = error }
        // Keep the files and the exact owner if shutdown cannot be confirmed.
        try await fixture.bridge.disconnectAndJoin()
        try FileManager.default.removeItem(at: fixture.root)
        if let bodyError { throw bodyError }
    }
}

/// A retained private pipe records the real bridge's requests. Tests supply only the runtime's
/// replies, so command tracking, retry admission and mounted controls remain the product's code.
@MainActor
final class UpdateStepRuntimeFixture {
    enum Failure: Error { case timeout }
    let root: URL
    let requestsFile: URL
    let bridge: RuntimeBridge
    let store: DesktopStore
    let heldState: [String: Any] = [
        "phase": "waiting", "mode": "home", "pending": "update",
        "installationId": "desktop-0000000000000001",
    ]

    init() throws {
        let selected = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-update-step-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: selected, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        root = URL(fileURLWithPath: try DesktopCanonicalPath.resolve(selected.path), isDirectory: true)
        let manifest = Data(#"{"format":1,"codeUsageProtocol":1,"processAuthorityProtocol":3,"runtimeLauncher":"runtime-exec","inventory":[{"path":"node","executable":true},{"path":"runtime-exec","executable":true}]}"#.utf8)
        let epoch = SHA256.hash(data: manifest).map { String(format: "%02x", $0) }.joined()
        let runtime = root.appendingPathComponent(epoch)
        let script = runtime.appendingPathComponent("packages/cli/dist/index.js")
        requestsFile = script.appendingPathExtension("requests")
        try FileManager.default.createDirectory(at: script.deletingLastPathComponent(), withIntermediateDirectories: true)
        try manifest.write(to: runtime.appendingPathComponent("desktop-runtime.json"))
        try Data("inert fixture entry".utf8).write(to: script)
        try Data().write(to: requestsFile)
        let helper = #"""
        #!/bin/sh
        while IFS= read -r frame; do
          printf '%s\n' "$frame" >> "$2.requests"
          case "$frame" in *'"command":"fixtureExit"'*) exit 0 ;; esac
        done
        """#
        let executable = runtime.appendingPathComponent("runtime-exec")
        try Data(helper.utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        bridge = RuntimeBridge(preparation: { _ in
            try (runtime, DesktopRuntimeUsageLease.acquire(runtime: runtime))
        })
        store = DesktopStore(startRuntime: false, runtimeBridge: bridge, monitorPrerequisites: false)
        try publish(["event": "state", "state": heldState])
    }

    func requests() throws -> [[String: Any]] {
        try String(contentsOf: requestsFile, encoding: .utf8).split(separator: "\n").compactMap {
            try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
        }
    }

    func request(_ name: String, index: Int = 0) async throws -> [String: Any] {
        var result: [String: Any]?
        try await waitUntil {
            let matches = try self.requests().filter { $0["command"] as? String == name }
            if matches.indices.contains(index) { result = matches[index] }
            return result != nil
        }
        return try XCTUnwrap(result)
    }

    func reply(to request: [String: Any], result: [String: Any]? = nil, error: String? = nil) throws {
        var envelope: [String: Any] = ["id": try XCTUnwrap(request["id"] as? String), "ok": error == nil]
        if let result { envelope["result"] = result }
        if let error { envelope["error"] = ["code": "UPDATE_TEST_UNAVAILABLE", "message": error] }
        try publish(envelope)
    }

    func publish(_ envelope: [String: Any]) throws {
        let bytes = try JSONSerialization.data(withJSONObject: envelope.merging(["version": 1]) { $1 })
        try bridge.onEnvelope?(JSONDecoder().decode(BridgeEnvelope.self, from: bytes))
    }

    func waitUntil(_ predicate: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < deadline {
            if try predicate() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        throw Failure.timeout
    }
}
