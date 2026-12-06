// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class AutomaticStartupTests: XCTestCase {
    func testDurableOwnedInstallationAttemptsOnceAndNeverOverridesLaterRevocation() async {
        var receipts = Set<String>()
        var calls = 0
        var status = DesktopAutomaticStartup.Status.disabled
        let scope = "desktop-0000000000000001"
        let flow = DesktopAutomaticStartup(read: { status }, register: {
            XCTAssertTrue(receipts.contains(scope), "Receipt must precede the OS request")
            calls += 1
            status = .enabled
        }, attempted: { receipts.contains($0) }, remember: { _ = receipts.insert($0) })
        flow.bindInstallation(scope)
        await flow.ensureForExplicitSetup(installationId: scope)
        XCTAssertEqual(calls, 1)
        XCTAssertTrue(flow.ready)
        status = .disabled
        flow.refresh()
        await flow.ensureForExplicitSetup(installationId: scope)
        XCTAssertEqual(calls, 1)
        XCTAssertFalse(flow.ready)
        let relaunched = DesktopAutomaticStartup(
            read: { status },
            register: { calls += 1 },
            attempted: { receipts.contains($0) },
            remember: { _ = receipts.insert($0) }
        )
        relaunched.bindInstallation(scope)
        await relaunched.ensureForExplicitSetup(installationId: scope)
        XCTAssertEqual(calls, 1, "Relaunch must retain the once-attempted receipt")
    }

    func testAlreadyEnabledOrPendingInstallationIsInitializedBeforeLaterRevocation() async {
        for initial in [DesktopAutomaticStartup.Status.enabled, .approvalRequired] {
            var receipts = Set<String>()
            var calls = 0
            var status = initial
            let scope = "desktop-0000000000000004"
            let flow = DesktopAutomaticStartup(
                read: { status },
                register: { calls += 1 },
                attempted: { receipts.contains($0) },
                remember: { _ = receipts.insert($0) }
            )
            flow.bindInstallation(scope)
            await flow.ensureForExplicitSetup(installationId: scope)
            XCTAssertTrue(receipts.contains(scope))
            XCTAssertEqual(calls, 0)
            status = .disabled
            await flow.ensureForExplicitSetup(installationId: scope)
            XCTAssertEqual(calls, 0, "Previously observed startup must never be silently re-enabled after revocation")
            XCTAssertFalse(flow.ready)
        }
    }

    func testQueuedOldInstallationCannotRebindOrRegisterAfterReplacementOrRetirement() async {
        var calls = 0
        var receipts = Set<String>()
        let first = "desktop-0000000000000001", next = "desktop-0000000000000002"
        let flow = DesktopAutomaticStartup(
            read: { .disabled },
            register: { calls += 1 },
            attempted: { receipts.contains($0) },
            remember: { _ = receipts.insert($0) }
        )
        flow.bindInstallation(first)
        let stale = Task { await flow.ensureForExplicitSetup(installationId: first) }
        flow.bindInstallation(next)
        await stale.value
        XCTAssertEqual(calls, 0)
        XCTAssertFalse(receipts.contains(first))
        await flow.ensureForExplicitSetup(installationId: next)
        XCTAssertEqual(calls, 1)
        flow.bindInstallation(nil)
        await flow.ensureForExplicitSetup(installationId: next)
        XCTAssertEqual(calls, 1)
        XCTAssertFalse(flow.ready)
    }

    func testCancelledStartupRequestHasNoOsEffectOrAttemptReceipt() async {
        var calls = 0
        var receipts = Set<String>()
        let scope = "desktop-0000000000000003"
        let flow = DesktopAutomaticStartup(
            read: { .disabled },
            register: { calls += 1 },
            attempted: { receipts.contains($0) },
            remember: { _ = receipts.insert($0) }
        )
        flow.bindInstallation(scope)
        let task = Task { await flow.ensureForExplicitSetup(installationId: scope) }
        task.cancel()
        await task.value
        XCTAssertEqual(calls, 0)
        XCTAssertTrue(receipts.isEmpty)
    }

    func testRegistrationAcknowledgementIsPendingUntilActualSystemStatusIsEnabled() async {
        var status = DesktopAutomaticStartup.Status.disabled
        let flow = DesktopAutomaticStartup(read: { status }, register: { status = .approvalRequired })
        flow.refresh()
        XCTAssertFalse(flow.ready)
        await flow.enable()
        XCTAssertEqual(flow.status, .approvalRequired)
        XCTAssertFalse(flow.ready)
        status = .enabled
        flow.refresh()
        XCTAssertTrue(flow.ready)
        status = .disabled
        flow.refresh()
        XCTAssertFalse(flow.ready, "Revocation must invalidate required setup")
    }

    func testRegistrationFailureCannotSetEnabledFromRequestedIntent() async {
        let flow = DesktopAutomaticStartup(read: { .disabled }, register: { throw URLError(.cannotConnectToHost) })
        await flow.enable()
        XCTAssertFalse(flow.ready)
        XCTAssertEqual(flow.status, .disabled)
        XCTAssertNotNil(flow.error)
    }

    func testConcurrentEnableRequestsAreCoalesced() async throws {
        var calls = 0
        var complete: CheckedContinuation<Void, Never>?
        let flow = DesktopAutomaticStartup(read: { .approvalRequired }, register: { calls += 1
            await withCheckedContinuation { complete = $0 }
        })
        let first = Task { await flow.enable() }
        let end = ContinuousClock.now + .seconds(2)
        while complete == nil, ContinuousClock.now < end {
            try await Task.sleep(for: .milliseconds(10))
        }
        await flow.enable()
        XCTAssertEqual(calls, 1)
        let continuation = try XCTUnwrap(complete)
        continuation.resume()
        await first.value
        XCTAssertFalse(flow.ready)
    }

    func testPreRuntimeRequiredRepairUsesActualNativeStatusAndNeverReopensRetiredSetup() {
        let flow = DesktopAutomaticStartup(read: { .approvalRequired }, register: {})
        let store = DesktopStore(startRuntime: false, automaticStartup: flow)
        flow.refresh()
        store.failure = "The fictional runtime is unavailable"
        XCTAssertTrue(store.startupRepairRequired)
        store.backgroundStartupBlock = .helperUnavailable
        XCTAssertTrue(store.startupRepairRequired)
        store.state = DesktopState(phase: .waiting, retired: true)
        XCTAssertFalse(store.startupRepairRequired)
        store.failure = nil
        XCTAssertFalse(store.startupRepairRequired)
    }

    func testNativeOwnerMismatchKeepsPortableReadyFromCompletingSetup() throws {
        let flow = DesktopAutomaticStartup(read: { .enabled }, register: {})
        let bridge = RuntimeBridge()
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, automaticStartup: flow, nativeOwnerVerified: true)
        store.state = try JSONDecoder().decode(
            DesktopState.self,
            from: Data(
                #"{"phase":"ready","mode":"joined","encrypted":true,"installationId":"desktop-0000000000000001","connection":{"url":"http://localhost","token":"fixture-only"}}"#
                    .utf8
            )
        )
        bridge.onStartupBlocked?(.ownerMismatch)
        XCTAssertFalse(store.nativeOwnerReady)
        XCTAssertFalse(store.state.canOpenLibrary)
        XCTAssertNil(store.api)
        XCTAssertFalse(store.requiredSetupReady)
        XCTAssertTrue(store.requiredSetupNeedsAction)
        let ready = try JSONDecoder().decode(
            BridgeEnvelope.self,
            from: Data(
                #"{"version":1,"id":"fixture-ready","ok":true,"result":{"phase":"ready","mode":"joined","encrypted":true,"installationId":"desktop-0000000000000001","connection":{"url":"http://localhost","token":"fixture-only"}}}"#
                    .utf8
            )
        )
        bridge.onEnvelope?(ready)
        XCTAssertEqual(store.backgroundStartupBlock, .ownerMismatch)
        XCTAssertFalse(store.state.canOpenLibrary)
        XCTAssertNil(store.api)
        store.backgroundStartupBlock = nil
        XCTAssertFalse(store.nativeOwnerReady, "Clearing presentation alone cannot verify the owner")
        bridge.onStartupBlocked?(nil)
        XCTAssertTrue(store.nativeOwnerReady, "Only the authenticated native callback confirms the owner")
        XCTAssertFalse(store.state.canOpenLibrary, "A fresh runtime status is still required")
    }

    func testRetainedApplicationCannotBecomeInstalledFromStartupOrPortableReady() async throws {
        let bridge = RuntimeBridge()
        let flow = DesktopAutomaticStartup(read: { .enabled }, register: {})
        let store = DesktopStore(startRuntime: false, runtimeBridge: bridge, automaticStartup: flow, nativeOwnerVerified: true)
        let epoch = String(repeating: "a", count: 64)
        store.state = DesktopState(phase: .waiting, installationId: "desktop-0000000000000001")
        bridge.onApplicationOwnership?(.init(
            state: .verified,
            codeEpoch: epoch,
            originEpoch: epoch,
            presentation: .retained,
            installation: .recoveredVersionInstallNeeded,
            installationId: "desktop-0000000000000001"
        ))
        flow.refresh()
        XCTAssertTrue(flow.ready)
        XCTAssertFalse(store.applicationInstallationCurrent)
        XCTAssertFalse(store.requiredSetupReady)
        XCTAssertTrue(store.requiredSetupNeedsAction)
        try await DesktopSnapshotRenderer.render(
            DesktopStartupPrerequisiteView().environment(store),
            name: "startup-recovered-install-needed",
            size: CGSize(width: 620, height: 340)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Finish installing Omnesis", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Opens when you sign in", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.elements(in: view).contains {
                $0.accessibilityIdentifier() == "startup-enable"
            })
        }
        bridge.onStartupBlocked?(nil)
        XCTAssertFalse(store.applicationInstallationCurrent, "An enabled login item and control connection cannot install a retained app")
        bridge.onApplicationOwnership?(.init(
            state: .verified,
            codeEpoch: epoch,
            originEpoch: epoch,
            presentation: .installedOrigin,
            installation: .current,
            installationId: "desktop-0000000000000001"
        ))
        XCTAssertTrue(store.applicationInstallationCurrent, "Only native authenticated installed-origin evidence changes this requirement")
        XCTAssertFalse(store.requiredSetupReady, "The remaining library prerequisites still need their own evidence")
    }

    func testMountedStartupRowFollowsTheSystemSettingWithoutACheckButton() async throws {
        var status = DesktopAutomaticStartup.Status.approvalRequired
        var settingsOpened = 0
        let flow = DesktopAutomaticStartup(read: { status }, register: {})
        let store = DesktopStore(startRuntime: false, automaticStartup: flow, nativeOwnerVerified: true)
        let hosting = NSHostingView(rootView: DesktopStartupPrerequisiteView(openLoginItems: { settingsOpened += 1 })
            .environment(store).padding(24).omnesisTheme())
        hosting.frame = NSRect(x: 0, y: 0, width: 600, height: 200)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        flow.refresh()
        try await Task.sleep(for: .milliseconds(100))
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        XCTAssertFalse(try DesktopAccessibilityDriver.contains("Check again", in: hosting))
        try DesktopAccessibilityDriver.press("startup-approve", in: hosting)
        XCTAssertEqual(settingsOpened, 1)
        XCTAssertFalse(flow.ready, "Opening Login Items is not approval")
        status = .enabled
        try await Task.sleep(for: .seconds(4))
        XCTAssertTrue(flow.ready, "The mounted row re-reads the system setting by itself")
    }

    func testStartupRowRendersEachRequiredState() async throws {
        for status in [DesktopAutomaticStartup.Status.approvalRequired, .disabled, .enabled] {
            let flow = DesktopAutomaticStartup(read: { status }, register: {})
            let store = DesktopStore(startRuntime: false, automaticStartup: flow, nativeOwnerVerified: true)
            flow.refresh()
            try await DesktopSnapshotRenderer.render(
                DesktopRowGroup { DesktopStartupPrerequisiteView(openLoginItems: {}) }.environment(store).padding(28),
                name: status == .approvalRequired ? "startup-approval-required" : status == .disabled ?
                    "startup-required-disabled" : "startup-enabled",
                size: CGSize(width: 640, height: 200)
            ) { view in
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Check again", in: view))
                XCTAssertFalse(try DesktopAccessibilityDriver.contains("Required", in: view))
            }
        }
    }
}
