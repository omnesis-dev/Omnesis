// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Opening at login for a library that is set up and turned it on.
@MainActor
private final class LoginItem {
    static let library = "desktop-0000000000000001"
    var status = DesktopAutomaticStartup.Status.enabled
    private var attempted: Set<String> = [library]
    private(set) lazy var startup = DesktopAutomaticStartup(
        read: { [unowned self] in self.status },
        register: { [unowned self] in self.status = .enabled },
        unregister: { [unowned self] in self.status = .disabled },
        attempted: { [unowned self] in self.attempted.contains($0) },
        remember: { [unowned self] in self.attempted.insert($0) },
        forget: { [unowned self] in self.attempted.remove($0) }
    )

    init() { startup.bindInstallation(Self.library) }
}

/// Stopping, going back and trying again: each leaves the person where they can choose, says why
/// something was refused, and loses nothing they entered.
@MainActor
final class DesktopChangeOfMindTests: XCTestCase {
    private static let size = CGSize(width: 1080, height: 740)

    private func state(_ json: String) throws -> DesktopState {
        try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
    }

    private func has(_ identifier: String, in view: NSView) throws -> Bool {
        try DesktopAccessibilityDriver.elements(in: view).contains { $0.accessibilityIdentifier() == identifier }
    }

    private func withRuntime(_ body: @MainActor (UpdateStepRuntimeFixture) async throws -> Void) async throws {
        let fixture = try UpdateStepRuntimeFixture()
        var bodyError: Error?
        do {
            try await fixture.bridge.start()
            try await body(fixture)
        } catch { bodyError = error }
        try await fixture.bridge.disconnectAndJoin()
        try FileManager.default.removeItem(at: fixture.root)
        if let bodyError { throw bodyError }
    }

    private func refuse(_ request: [String: Any], code: String, _ message: String, in fixture: UpdateStepRuntimeFixture) throws {
        try fixture.publish([
            "id": XCTUnwrap(request["id"] as? String), "ok": false, "error": ["code": code, "message": message],
        ])
    }

    func testSetupCanBeStoppedWhileItRunsAndSaysNothingWentWrong() async throws {
        try await withRuntime { fixture in
            let store = fixture.store
            store.state = try self.state(#"{"phase":"chooseHome"}"#)
            store.command("connect")
            let connect = try await fixture.request("connect")
            try fixture.publish(["event": "interaction", "interaction": [
                "id": "setup-1", "kind": "setupProgress", "mode": "home",
                "steps": ["install", "background", "start"], "step": "install",
            ]])
            XCTAssertNotNil(store.setupProgress)
            try await DesktopSnapshotRenderer.render(
                DesktopOnboardingView().environment(store), name: "setup-progress-cancel", size: Self.size
            ) { view in
                XCTAssertTrue(try self.has("setup-cancel", in: view))
            }
            store.cancelSetup()
            _ = try await fixture.request("cancel")
            try self.refuse(connect, code: "CANCELLED", "The operation was cancelled.", in: fixture)
            XCTAssertNil(store.failure, "Stopping setup on purpose is not a failure")
            XCTAssertNil(store.setupProgress)
            XCTAssertFalse(store.busy)
            store.cancelSetup()
            XCTAssertEqual(try fixture.requests().filter { $0["command"] as? String == "cancel" }.count, 1)
        }
    }

    func testARefusedSignInKeepsItsReasonOnThePageItWasAskedFrom() async throws {
        try await withRuntime { fixture in
            let store = fixture.store
            let page = #"{"phase":"accountRequired","mode":"home"}"#
            store.state = try self.state(page)
            store.command("connect")
            let reason = "This invitation was already used."
            try fixture.reply(to: await fixture.request("connect"), result: ["phase": "error", "mode": "home", "message": reason])
            XCTAssertTrue(store.stepWasRefused)
            XCTAssertTrue(store.commandAutomatically("status"))
            try fixture.reply(to: await fixture.request("status"), result: ["phase": "accountRequired", "mode": "home"])
            XCTAssertEqual(store.failure, reason, "A routine check must not take the reason away")
            try await DesktopSnapshotRenderer.render(
                DesktopOnboardingView().environment(store), name: "sign-in-refused", size: Self.size
            ) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(reason, in: view))
                XCTAssertTrue(try self.has("account-other-library", in: view))
                XCTAssertTrue(try self.has("setup-settings", in: view))
            }
            store.command("connect")
            XCTAssertNil(store.failure, "Trying again starts clean")
        }
    }

    func testGoingBackFromAQuestionDeclinesItSoItsOperationEnds() async throws {
        try await withRuntime { fixture in
            let store = fixture.store
            store.command("connect")
            _ = try await fixture.request("connect")
            try fixture.publish(["event": "interaction", "interaction": ["id": "question-1", "kind": "compareCode", "code": "123456"]])
            XCTAssertNotNil(store.questionOnPage)
            store.questionOnPage = nil
            XCTAssertNil(store.interaction)
            _ = try await fixture.request("cancel")
        }
    }

    func testAnAnsweredQuestionShowsThatTheConnectionFinishesUntilItEnds() async throws {
        try await withRuntime { fixture in
            let store = fixture.store
            store.state = try self.state(#"{"phase":"welcome"}"#)
            store.command("connect")
            let connect = try await fixture.request("connect")
            XCTAssertFalse(store.finishingSetup, "Nothing was asked yet")
            try fixture.publish(["event": "interaction", "interaction": ["id": "question-1", "kind": "compareCode", "code": "123456"]])
            store.respond("yes", interactionID: "question-1")
            XCTAssertTrue(store.finishingSetup)
            try await DesktopSnapshotRenderer.render(
                DesktopOnboardingView().environment(store), name: "setup-finishing", size: Self.size
            ) { view in
                XCTAssertTrue(try self.has("connecting-progress", in: view))
            }
            try self.refuse(connect, code: "OFFLINE", "The library could not be reached.", in: fixture)
            XCTAssertFalse(store.finishingSetup, "A connection that ended is no longer finishing")
            store.command("connect")
            _ = try await fixture.request("connect", index: 1)
            XCTAssertFalse(store.finishingSetup, "The next connection asks its own questions")
        }
    }

    func testWhatWasEnteredToConnectAnAccountIsKeptButNewTermsAreAcceptedAgain() throws {
        let terms = try XCTUnwrap(URL(string: "https://certificates.example.com/terms-1"))
        let changed = try XCTUnwrap(URL(string: "https://certificates.example.com/terms-2"))
        var draft = DesktopAccountDraft()
        XCTAssertFalse(draft.accepts(nil))
        draft.invitation = "invented-invitation"
        draft.accept(terms, true)
        XCTAssertTrue(draft.accepts(terms))
        XCTAssertFalse(draft.accepts(changed))
        draft.accept(terms, false)
        XCTAssertFalse(draft.accepts(terms))
        XCTAssertEqual(draft.invitation, "invented-invitation")
    }

    func testWelcomeOffersToRestoreABackup() async throws {
        let store = DesktopStore.preview()
        try await DesktopSnapshotRenderer.render(DesktopOnboardingView().environment(store), name: "welcome-restore", size: Self.size) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Restore from a Backup…", in: view))
            try DesktopAccessibilityDriver.press("welcome-restore", in: view)
        }
        XCTAssertTrue(store.presentRestore)
    }

    func testAnotherLibraryCanBeChosenFromSettings() async throws {
        for (mode, title) in [("home", "Use a library on another computer"), ("joined", "Use a different library")] {
            let store = DesktopStore.preview()
            store.state = try state(#"{"phase":"waiting","mode":"\#(mode)","installationId":"desktop-0000000000000001"}"#)
            store.settingsTab = DesktopSettingsTab.general.rawValue
            try await DesktopSnapshotRenderer.render(
                NavigationStack { DesktopSettingsView() }.environment(store), name: "settings-switch-library-\(mode)",
                size: CGSize(width: 860, height: 1500)
            ) { view in
                XCTAssertTrue(try DesktopAccessibilityDriver.contains(title, in: view))
                XCTAssertTrue(try self.has("settings-switch-library-start", in: view))
                XCTAssertTrue(try self.has("settings-reset", in: view))
            }
        }
    }

    func testErasingTheLibrarySaysTheOtherDevicesLoseIt() {
        XCTAssertEqual(DesktopRemovalView.homeWarning(erase: true), "Your other devices lose it too. Only a backup can bring it back.")
        XCTAssertFalse(DesktopRemovalView.homeWarning(erase: false).contains("backup"))
    }

    func testARemovalThatDoesNotGoAheadOpensOmnesisAtLoginAgain() async throws {
        let login = LoginItem()
        try login.startup.turnOffForRemoval()
        XCTAssertEqual(login.status, .disabled)
        await login.startup.restoreAfterFailedRemoval()
        XCTAssertEqual(login.status, .enabled)

        login.status = .disabled
        try login.startup.turnOffForRemoval()
        await login.startup.restoreAfterFailedRemoval()
        XCTAssertEqual(login.status, .disabled, "A person who had turned it off is not overridden")
    }

    func testAStateThatArrivesDuringARemovalLeavesOpeningAtLoginOff() async throws {
        let login = LoginItem()
        try login.startup.turnOffForRemoval()
        await login.startup.ensureForExplicitSetup(installationId: LoginItem.library)
        XCTAssertEqual(login.status, .disabled, "Omnesis would open again after it was removed")

        login.startup.bindInstallation(nil)
        login.startup.removalFinished()
        login.startup.bindInstallation(LoginItem.library)
        await login.startup.ensureForExplicitSetup(installationId: LoginItem.library)
        XCTAssertEqual(login.status, .enabled, "The next setup of this library turns it on again")

        login.status = .disabled
        try login.startup.turnOffForRemoval()
        login.startup.removalFinished()
        await login.startup.ensureForExplicitSetup(installationId: LoginItem.library)
        XCTAssertEqual(login.status, .disabled, "A person who had turned it off is not overridden")
    }

    func testALostBackgroundServiceIsOpenedAgainFromItsStrip() async throws {
        var opened = 0
        let bridge = RuntimeBridge(preparation: { _ in
            opened += 1
            throw CancellationError()
        })
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.state = DesktopState(phase: .ready, mode: "home")
        bridge.onFailure?("The background service stopped.")
        XCTAssertTrue(store.canReopenRuntime)
        XCTAssertNotNil(store.failure)
        store.dismissFailure()
        XCTAssertNil(store.failure)
        let deadline = ContinuousClock.now + .seconds(3)
        while opened == 0, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(opened, 1)
        await store.cancelStartup()
    }

    func testALostBackgroundServiceComesBackByItselfAFewTimes() async throws {
        var opened = 0
        let bridge = RuntimeBridge(preparation: { _ in
            opened += 1
            throw CancellationError()
        })
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, nativeOwnerVerified: true, monitorPrerequisites: false)
        store.recoversRuntime = true
        store.recoveryDelays = [.milliseconds(10)]
        store.state = DesktopState(phase: .ready, mode: "home")
        bridge.onFailure?("The background service stopped.")
        XCTAssertNil(store.failure, "The person hears of it only when it does not come back")
        let deadline = ContinuousClock.now + .seconds(3)
        while opened == 0, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(opened, 1)
        await store.cancelStartup()
    }

    func testANewSearchModelIsConfirmedEvenOnThisComputer() {
        let local = DesktopModelChoice(id: "local/demo", title: "Demo", onHost: true, apply: .activate("demo", "embedder"), model: "Demo Search")
        let remote = DesktopModelChoice(id: "demo/one", title: "One", onHost: false, apply: .assign("demo/one"), provider: "Example AI")
        XCTAssertTrue(DesktopModelCapabilityPage.needsConfirmation(local, role: "embedder"))
        XCTAssertFalse(DesktopModelCapabilityPage.needsConfirmation(local, role: "agent"))
        XCTAssertTrue(DesktopModelCapabilityPage.needsConfirmation(remote, role: "agent"))
        XCTAssertEqual(DesktopModelCapabilityPage.confirmationTitle(local, role: "embedder", recipient: ""), "Use Demo Search?")
        XCTAssertTrue(DesktopModelCapabilityPage.confirmation(local, role: "embedder", recipient: "")
            .contains("prepares everything in your library again"))
        let sent = DesktopModelCapabilityPage.confirmation(remote, role: "agent", recipient: "Example AI")
        XCTAssertTrue(sent.hasPrefix("Example AI receives what Omnesis needs for this work."))
        XCTAssertFalse(sent.contains("again"))
    }

    func testAModelThatSearchesPicturesSaysThatCopiesAreSent() {
        let role = DesktopImageSearch.role
        let remote = DesktopModelChoice(id: "demo/one", title: "One", onHost: false, apply: .assign("demo/one"), provider: "Example AI")
        XCTAssertTrue(DesktopModelCapabilityPage.needsConfirmation(remote, role: role))
        XCTAssertEqual(
            DesktopModelCapabilityPage.confirmationTitle(remote, role: role, recipient: "Example AI"),
            PictureCopy.sendCopiesQuestion("Example AI")
        )
        let sent = DesktopModelCapabilityPage.confirmation(remote, role: role, recipient: "Example AI")
        XCTAssertTrue(sent.contains("will receive the small copy of every picture Omnesis keeps"))
        XCTAssertTrue(sent.contains("Originals are not sent."))
    }

    func testAProblemStandsWhileItsSourceTriesAgain() throws {
        func health(_ json: String) throws -> DesktopSourceHealth {
            try JSONDecoder().decode(DesktopSourceHealth.self, from: Data(json.utf8))
        }
        let failed = try health(#"{"sourceId":"invented:example","state":"error","errorMessage":"The server refused."}"#)
        let trying = try health(#"{"sourceId":"invented:example","state":"syncing"}"#)
        XCTAssertFalse(trying.needsAttention)
        let retry = trying.following(failed)
        XCTAssertTrue(retry.needsAttention)
        XCTAssertTrue(trying.following(retry).needsAttention, "A second look at the same attempt changes nothing")
        let bringing = try health(#"{"sourceId":"invented:example","state":"syncing","progress":{"processed":4}}"#)
        XCTAssertFalse(bringing.following(retry).needsAttention, "An attempt that brings something in ends the problem")
        XCTAssertFalse(try health(#"{"sourceId":"invented:example","state":"synced"}"#).following(retry).needsAttention)
    }

    func testAnOlderOmnesisSaysWhereToGetANewOne() async throws {
        let store = DesktopStore.preview()
        store.state = try state(#"{"phase":"waiting","mode":"home","pending":"update"}"#)
        store.update = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(
            #"{"kind":"desktopUpdate","phase":"application-older","currentVersion":"1.2.2","targetVersion":"1.2.1","message":"Install a newer Omnesis."}"#.utf8
        ))
        try await DesktopSnapshotRenderer.render(
            NavigationStack { DesktopUpdatesView(loadStatus: false) }.environment(store), name: "update-older-settings", size: CGSize(width: 860, height: 500)
        ) { view in
            XCTAssertTrue(try self.has("update-get-omnesis", in: view))
        }
    }
}
