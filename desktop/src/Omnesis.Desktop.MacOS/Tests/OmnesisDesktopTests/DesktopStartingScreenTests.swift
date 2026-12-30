// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopStartingScreenTests: XCTestCase {
    func testNewWindowFitsCompactScreensAndKeepsItsPreferredSizeOnLargeOnes() {
        let compact = OmnesisDesktopApp.initialSize(visible: CGSize(width: 1024, height: 700))
        XCTAssertLessThanOrEqual(compact.width, 1024)
        XCTAssertLessThan(compact.height, 700)
        XCTAssertGreaterThanOrEqual(compact.width, 860)
        XCTAssertGreaterThanOrEqual(compact.height, 600)
        let preferred = CGSize(width: 1080, height: 740)
        XCTAssertEqual(OmnesisDesktopApp.initialSize(visible: CGSize(width: 1600, height: 1000)), preferred)
        XCTAssertEqual(OmnesisDesktopApp.initialSize(visible: nil), preferred)
    }

    private func store(setUp: Bool) -> DesktopStore {
        let memory = DesktopSetupMemory(defaults: nil)
        if setUp { memory.markCompleted() }
        return DesktopStore(
            startRuntime: false,
            automaticStartup: DesktopAutomaticStartup(read: { .enabled }, register: {}, unregister: {}),
            serverPower: DesktopMacServerPowerFlow(probe: { DesktopMacServerPowerObservation(status: .ready) }),
            nativeOwnerVerified: true,
            setupMemory: memory
        )
    }

    private let connection = try! JSONDecoder().decode(
        DesktopConnection.self,
        from: Data(#"{"url":"https://127.0.0.1:17600","token":"token"}"#.utf8)
    )

    func testSetupIsRememberedAcrossLaunchesOnlyThroughItsDefaults() throws {
        let suite = "dev.omnesis.starting-tests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        XCTAssertFalse(DesktopSetupMemory(defaults: defaults).completed)
        DesktopSetupMemory(defaults: defaults).markCompleted()
        XCTAssertTrue(DesktopSetupMemory(defaults: defaults).completed, "A later launch remembers finished setup")
        XCTAssertFalse(DesktopSetupMemory(defaults: nil).completed)
    }

    func testOpeningTheLibraryOnceMarksSetupComplete() {
        let store = store(setUp: false)
        store.state = DesktopState(phase: .ready, mode: "home", connection: nil, encrypted: true)
        XCTAssertFalse(store.setupMemory.completed, "Checking protection is not yet a finished setup")
        store.state = DesktopState(
            phase: .ready,
            mode: "home",
            connection: connection,
            encrypted: true
        )
        XCTAssertTrue(store.setupMemory.completed)
    }

    func testFirstLaunchNeverShowsTheStartingScreen() {
        let store = store(setUp: false)
        XCTAssertFalse(store.showsStartingScreen)
        store.state = DesktopState(phase: .waiting, mode: "home")
        XCTAssertFalse(store.showsStartingScreen)
    }

    func testLaunchAfterSetupShowsTheStartingScreenUntilTheLibraryOpens() {
        let store = store(setUp: true)
        XCTAssertTrue(store.showsStartingScreen, "Before the runtime reports, never the welcome")
        store.state = DesktopState(phase: .waiting, mode: "home")
        XCTAssertTrue(store.showsStartingScreen)
        store.state = DesktopState(phase: .ready, mode: "home", encrypted: true)
        XCTAssertTrue(store.showsStartingScreen)
        store.state = DesktopState(
            phase: .ready,
            mode: "home",
            connection: connection,
            encrypted: true
        )
        XCTAssertFalse(store.showsStartingScreen, "The library itself replaces the starting screen")
    }

    func testAnythingThatNeedsThePersonLeavesTheStartingScreen() {
        let store = store(setUp: true)
        store.failure = "The library could not start."
        XCTAssertFalse(store.showsStartingScreen)
        store.failure = nil
        for phase in [DesktopPhase.welcome, .chooseHome, .accountRequired, .preparing, .error] {
            store.state = DesktopState(phase: phase, mode: "home")
            XCTAssertFalse(store.showsStartingScreen, "\(phase) shows its own setup screen")
        }
        store.state = DesktopState(phase: .waiting, mode: "joined")
        XCTAssertFalse(store.showsStartingScreen, "Looking for a library on another computer shows its own choices")
        store.state = DesktopState(phase: .waiting, mode: "home", retired: true)
        XCTAssertFalse(store.showsStartingScreen, "A stopped library says so")
        store.state = DesktopState(phase: .waiting, mode: "home", pending: "restore")
        XCTAssertFalse(store.showsStartingScreen, "A pending restore needs its recovery screen")
        store.state = DesktopState(phase: .waiting, mode: "home", pendingSignIn: "collector")
        XCTAssertFalse(store.showsStartingScreen, "A waiting sign-in needs its own action")
        store.state = DesktopState(phase: .waiting, mode: "home")
        store.presentSettings = true
        XCTAssertFalse(store.showsStartingScreen)
    }

    func testTheReasonsTheRuntimeGivesAreShownAsTheyAre() {
        for reason in [
            "Omnesis could not connect. Check your internet connection and try again.",
            "Something on this network answered in place of Omnesis, so it did not connect. If the network has a sign-in page, as hotels do, open a website in your browser and sign in there, then try again.",
            "There is not enough free space on this computer. Free up some space, then try again.",
            "Omnesis is not allowed to save files in its own folder. Check the folder's permissions, then try again.",
            "Omnesis could not connect securely. Check the date and time on this computer. If they are right, try again later.",
            "The sign-in took too long, so nothing was changed. Sign in again.",
            "The request was declined on another device, so nothing was changed.",
            "Omnesis could not reach your library. Check your internet connection, and that the computer that keeps your library is on.",
        ] {
            XCTAssertEqual(DesktopFailureNotice.message(for: reason, libraryOpen: false), reason)
        }
    }

    func testTheAppDeclaresTheLanguageItIsWrittenIn() {
        XCTAssertEqual(Bundle.main.developmentLocalization, "en")
        XCTAssertEqual(Bundle.main.localizations, ["en"])
    }

    func testRetryDoesNotClaimToBeWaitingForARemoteComputer() async {
        let bridge = RuntimeBridge(preparation: { _ in
            try await Task.sleep(for: .seconds(30))
            throw CancellationError()
        })
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge)
        bridge.onStartupBlocked?(.unverifiedHelper)
        store.failure = DesktopBackgroundObserver.StartupBlock.unverifiedHelper.localizedDescription
        XCTAssertFalse(store.showsStartingScreen)
        XCTAssertTrue(DesktopFailureNotice.isPlain(store.failure ?? ""))
        store.failure = nil
        store.start()
        XCTAssertTrue(store.showsStartingScreen)
        XCTAssertFalse(store.stateReported)
        bridge.onStartupBlocked?(nil)
        XCTAssertTrue(store.showsStartingScreen)
        store.state = DesktopState(phase: .waiting, mode: "joined")
        XCTAssertFalse(store.showsStartingScreen, "Only a real report can select the remote wait")
        await store.cancelStartup()
    }

    func testReturningUserAlsoGetsHelpDuringALongLocalWait() async throws {
        let store = store(setUp: true)
        store.state = DesktopState(phase: .waiting, mode: "home")
        XCTAssertTrue(store.showsStartingScreen)
        try await DesktopSnapshotRenderer.render(
            DesktopStartingView().environment(\.desktopHelpDelay, .zero).environment(store),
            name: "starting-home-delayed",
            size: CGSize(width: 1080, height: 740)
        ) { host in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your library is taking longer to start", in: host))
            XCTAssertTrue(try DesktopAccessibilityDriver.element("waiting-local-login-items", in: host).isAccessibilityEnabled())
        }
    }

    func testStartingScreenRenders() async throws {
        try await DesktopSnapshotRenderer.render(
            DesktopRootView().environment(store(setUp: true)),
            name: "starting-before-report",
            size: CGSize(width: 1080, height: 740)
        )
        let checking = store(setUp: true)
        checking.state = DesktopState(phase: .ready, mode: "home", encrypted: true)
        try await DesktopSnapshotRenderer.render(
            DesktopRootView().environment(checking),
            name: "starting-checking",
            size: CGSize(width: 1080, height: 740)
        )
    }
}
