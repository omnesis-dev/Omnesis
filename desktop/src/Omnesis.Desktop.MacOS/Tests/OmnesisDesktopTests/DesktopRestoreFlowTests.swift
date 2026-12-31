// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
@testable import OmnesisDesktop
import SwiftUI
import XCTest

@MainActor
final class DesktopRestoreFlowTests: XCTestCase {
    func testRejectedBackupStaysOnRestorePageAndPreservesOtherFailuresAfterDismissal() async throws {
        let runtime = try UpdateStepRuntimeFixture()
        let root = runtime.root
        addTeardownBlock {
            try await runtime.bridge.disconnectAndJoin()
            try FileManager.default.removeItem(at: root)
        }
        try await runtime.bridge.start()
        let store = runtime.store
        store.state = DesktopState(phase: .waiting, mode: "home")
        // The number says which request of that command this one is.
        let refusals: [(String, Int, String, String?)] = [
            ("restorePreview", 0, "RESTORE_PREVIEW_REFUSED", nil),
            ("restorePreview", 1, "RESTORE_BACKUP_DAMAGED", nil),
            ("restoreImport", 0, "RESTORE_SELECTION_REFUSED", "Check your library connection."),
        ]
        for (command, index, code, existing) in refusals {
            store.failure = existing
            let fixture = Fixture()
            let flow = DesktopRestoreBackupFlow(store: store) { name, params in
                if name == command { return try await store.request(name, params: params) }
                return try await fixture.request(name, params: params)
            }
            flow.begin()
            await idle(flow)
            try flow.select(selection(fixture))
            let rejected = try await runtime.request(command, index: index)
            let message = "This backup could not be verified."
            try runtime.publish([
                "id": XCTUnwrap(rejected["id"] as? String), "ok": false,
                "error": ["code": code, "message": message],
            ])
            await idle(flow)
            XCTAssertEqual(flow.error, message)
            XCTAssertFalse(flow.canApply)
            XCTAssertEqual(store.failure, existing)
            await flow.cancel()
            XCTAssertNil(flow.slot)
            XCTAssertEqual(store.failure, existing)
        }
        // A command without a waiting restore page still needs its error shown.
        store.command("restorePreview")
        let unclaimed = try await runtime.request("restorePreview", index: 2)
        let message = "Check the backup and try again."
        try runtime.publish([
            "id": XCTUnwrap(unclaimed["id"] as? String), "ok": false,
            "error": ["code": "RESTORE_PREVIEW_REFUSED", "message": message],
        ])
        XCTAssertEqual(store.failure, message)
    }

    func testApplyingOutlivesTheBackupsPageAndStaysVisibleThroughStartupVerification() async throws {
        let fixture = Fixture()
        let store = DesktopStore.preview()
        let ready = try JSONDecoder().decode(DesktopState.self, from: Data(
            #"{"phase":"ready","mode":"home","encrypted":true,"connection":{"url":"https://localhost:17601","token":"fixture-token"}}"#.utf8
        ))
        store.state = ready
        fixture.holdApply = true
        fixture.includeLongReview = true
        let flow = DesktopRestoreBackupFlow(store: store) { [weak store] command, params in
            guard let store else { throw CancellationError() }
            if command == "restoreApply" {
                store.state = DesktopState(phase: .waiting, mode: "home")
                while fixture.holdApply { try await Task.sleep(for: .milliseconds(10)) }
                try Task.checkCancellation()
            }
            if command == "connect" { store.state = ready }
            return try await fixture.request(command, params: params)
        }
        flow.begin()
        await idle(flow)
        try flow.select(selection(fixture))
        await idle(flow)
        let page = DesktopRestoreBackupView(flow: flow).environment(store)
        let hosting = NSHostingView(rootView: AnyView(page))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1080, height: 720), styleMask: [.titled, .closable], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        defer {
            fixture.holdApply = false
            window.close()
        }
        hosting.sizingOptions = []
        window.contentView = hosting
        window.setContentSize(NSSize(width: 1080, height: 720))
        window.makeKeyAndOrderFront(nil)
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        try await wait { try DesktopAccessibilityDriver.contains("In this backup", in: hosting) }
        let stamp = try XCTUnwrap(flow.preview?.createdAt)
        let formatted = try XCTUnwrap(DesktopSourceText.date(stamp)).formatted(date: .abbreviated, time: .shortened)
        XCTAssertTrue(try DesktopAccessibilityDriver.contains(formatted, in: hosting))
        XCTAssertFalse(try DesktopAccessibilityDriver.contains(stamp, in: hosting))
        XCTAssertFalse(try DesktopAccessibilityDriver.contains("Watches", in: hosting))
        flow.confirmReplacement = true
        flow.apply()
        XCTAssertTrue(store.activeRestore === flow)
        try await wait { !store.state.canOpenLibrary }
        // The library's Settings stack disappears while the bridge is still applying the archive.
        hosting.rootView = AnyView(DesktopRootView().environment(store))
        try await wait { try DesktopAccessibilityDriver.contains("Replacing your library", in: hosting) }
        fixture.holdApply = false
        await idle(flow)
        try await wait { try DesktopAccessibilityDriver.contains("Your backup is in place", in: hosting) }
        XCTAssertEqual(flow.status?.status, .pending)
        XCTAssertFalse(flow.startupVerified)
        XCTAssertFalse(fixture.calls.contains("connect"), "Applying a backup cannot start the library")
        // AppKit can resize the host to the restore sheet after the library disappears.
        XCTAssertLessThanOrEqual(hosting.bounds.height, 720)
        try assertVisibleStart(in: hosting)
        fixture.healthy = true
        try DesktopAccessibilityDriver.press("restore-start-and-verify", in: hosting)
        await idle(flow)
        try await wait { try DesktopAccessibilityDriver.contains("Your backup is restored", in: hosting) }
        XCTAssertTrue(store.state.canOpenLibrary)
        XCTAssertEqual(fixture.calls.filter { $0 == "connect" }.count, 1)
        XCTAssertTrue(flow.startupVerified)
        XCTAssertEqual(flow.status?.status, .complete)
        XCTAssertFalse(fixture.calls.contains("restoreImportCancel"))
        XCTAssertNil(flow.error)
        XCTAssertNil(store.failure)
    }

    private func assertVisibleStart(in host: NSView) throws {
        let window = try XCTUnwrap(host.window)
        let viewport = window.convertToScreen(host.convert(host.bounds, to: nil))
        let start = try DesktopAccessibilityDriver.element("restore-start-and-verify", in: host)
        let frame = start.accessibilityFrame()
        XCTAssertFalse(frame.isEmpty)
        XCTAssertTrue(viewport.contains(frame), "The full primary action must fit without scrolling the saved choices")
        XCTAssertTrue(start.isAccessibilityEnabled())
        XCTAssertTrue(try DesktopAccessibilityDriver.contains("Finish Later", in: host))
    }

    private func wait(_ condition: () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while try !condition() {
            guard ContinuousClock.now < deadline else { throw URLError(.timedOut) }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    func testCancelledReplyAfterPublicationRefreshesPendingRecoveryInsteadOfAssumingNoChange() async throws {
        let fixture = Fixture()
        fixture.cancelReplyAfterCommit = true
        let flow = DesktopRestoreBackupFlow(request: fixture.request)
        flow.begin()
        await idle(flow)
        try flow.select(selection(fixture))
        await idle(flow)
        flow.confirmReplacement = true
        flow.apply()
        await idle(flow)
        XCTAssertNil(flow.outcome)
        XCTAssertEqual(flow.status?.status, .pending)
        XCTAssertFalse(flow.canApply, "A one-use confirmation must not be sent again")
        await flow.cancel()
        XCTAssertEqual(flow.status?.status, .pending)
        XCTAssertTrue(flow.needsRecoveryAttention)
        XCTAssertFalse(fixture.calls.contains("restoreImportCancel"))
        XCTAssertFalse(flow.startupVerified)
    }

    func testPreparingThisMacDoesNotSpeakOfABackup() async throws {
        var said: [String] = []
        var flow: DesktopRestoreBackupFlow!
        flow = DesktopRestoreBackupFlow { name, _ in
            said.append("\(name): \(flow.progress ?? "nothing")")
            throw CancellationError()
        }
        XCTAssertNil(flow.progress)
        flow.prepareHome(name: "Maya’s Mac")
        XCTAssertNotNil(flow.progress)
        while flow.busy {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(said.first, "prepare: Preparing this Mac. This can take a minute…")
        XCTAssertNil(flow.progress)
        said = []
        flow.begin()
        while flow.busy {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(said, ["restoreStatus: Working on the backup…"])
    }

    func testFreshHomeRequiresExplicitChoiceBeforeAnyRuntimeMutation() async throws {
        let flow = DesktopRestoreBackupFlow { name, _ in
            if name == "restoreStatus" {
                return try JSONDecoder().decode(
                    BridgeValue.self,
                    from: Data(#"{"kind":"desktopRestoreStatus","status":"idle","canRecover":false,"recoveryCopyRetained":false}"#.utf8)
                )
            }
            XCTFail("The fresh restore preview must not prepare a home without explicit consent")
            return .null
        }
        try await DesktopSnapshotRenderer.render(
            DesktopRestoreBackupView(flow: flow).environment(DesktopStore.preview()),
            name: "restore-fresh-home-explicit-choice",
            size: CGSize(width: 720, height: 700)
        )
    }

    func testRestoreOffersOnlySignInWhenSignupIsClosed() async throws {
        let fixture = Fixture()
        let flow = DesktopRestoreBackupFlow(request: fixture.request)
        let store = DesktopStore(startRuntime: false)
        let json = #"{"phase":"accountRequired","mode":"home","signup":{"policy":"closed","acmeTermsUrl":"https://ca.example.com/terms"}}"#
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(json.utf8))
        flow.observeAccountContext(store.state)
        try await DesktopSnapshotRenderer.render(
            DesktopRestoreBackupView(flow: flow).environment(store),
            name: "restore-account-signup-closed",
            size: CGSize(width: 720, height: 700)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Sign in with your existing Omnesis account.", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Connect My Account", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Create an account", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Invitation code or link", in: view))
        }
        XCTAssertFalse(fixture.calls.contains("connect"))
    }

    func testCommittedBackupRenderDoesNotClaimStartupVerification() async throws {
        let fixture = Fixture()
        fixture.includeLongReview = true
        let flow = DesktopRestoreBackupFlow(request: fixture.request)
        flow.begin()
        await idle(flow)
        try flow.select(selection(fixture))
        await idle(flow)
        flow.confirmReplacement = true
        flow.apply()
        await idle(flow)
        XCTAssertFalse(flow.startupVerified)
        XCTAssertEqual(flow.status?.review?.storageRetention.count, 16)
        let store = DesktopStore.preview(phase: .waiting)
        store.state = DesktopState(phase: .waiting, mode: "home", encrypted: true)
        try await DesktopSnapshotRenderer.render(
            DesktopRestoreBackupView(flow: flow).environment(store),
            name: "restore-committed-awaiting-startup",
            size: CGSize(width: 680, height: 540)
        ) { view in
            try self.assertVisibleStart(in: view)
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your choices before the restore", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your backup is in place", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Start Omnesis so it can check", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Your backup is restored", in: view))
        }
        XCTAssertFalse(flow.startupVerified)

        let account = #"{"phase":"accountRequired","mode":"home","signup":{"policy":"closed","acmeTermsUrl":"https://ca.example.com/terms"}}"#
        store.state = try JSONDecoder().decode(DesktopState.self, from: Data(account.utf8))
        flow.observeAccountContext(store.state)
        try await DesktopSnapshotRenderer.render(
            DesktopRestoreBackupView(flow: flow).environment(store),
            name: "restore-committed-account-required",
            size: CGSize(width: 680, height: 540)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Connect your account to finish the restore", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.element("restore-start-and-verify", in: view).isAccessibilityEnabled())
        }
        XCTAssertFalse(fixture.calls.contains("connect"))
    }

    func testPreviousLibraryRecoveryDoesNotClaimTheBackupWasApplied() async throws {
        let fixture = Fixture()
        fixture.applied = true
        let flow = DesktopRestoreBackupFlow(request: fixture.request)
        flow.begin()
        await idle(flow)
        flow.recoverPreviousLibrary()
        await idle(flow)
        XCTAssertEqual(flow.outcome?.status, .rolledBack)
        let store = DesktopStore.preview(phase: .waiting)
        store.state = DesktopState(phase: .waiting, mode: "home", encrypted: true)
        try await DesktopSnapshotRenderer.render(
            DesktopRestoreBackupView(flow: flow).environment(store),
            name: "restore-previous-awaiting-startup",
            size: CGSize(width: 720, height: 700)
        ) { view in
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Your previous library is back in place", in: view))
            XCTAssertTrue(try DesktopAccessibilityDriver.contains("Start Omnesis so it can check", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Your backup is in place", in: view))
            XCTAssertFalse(try DesktopAccessibilityDriver.contains("Your backup has been applied", in: view))
        }
    }

    @MainActor private final class Fixture {
        let id = "11b83913-f756-49de-b582-b53d7b76ff58"
        var calls: [String] = []
        var applied = false
        var rolledBack = false
        var healthy = false
        var completed = false
        var holdApply = false
        var includeLongReview = false
        var cancelReplyAfterCommit = false
        var needsCode = false
        var sawCode = false
        var bytes: Int64 = 0
        var maximum = 1_048_576
        var damaged = false
        var refusesImport = false
        func request(_ command: String, params: [String: BridgeValue]) async throws -> BridgeValue {
            calls.append(command)
            switch command {
            case "restoreRecover":
                rolledBack = true
                return try value(
                    #"{"kind":"desktopRestoreResult","status":"rolled-back","runtimeStopped":true,"recoveryCopyRetained":true}"#
                )
            case "restoreStatus":
                if rolledBack {
                    return try value(#"{"kind":"desktopRestoreStatus","status":"rolled-back","canRecover":false,"recoveryCopyRetained":true}"#)
                }
                var review = ""
                if includeLongReview, applied {
                    let rows = (1 ... 16).map { index in
                        #"{"sourceId":"example-\#(index)","maxAgeDays":90}"#
                    }.joined(separator: ",")
                    review = #","review":{"version":1,"modelAssignments":{},"storageRetention":[\#(rows)],"activityRetention":{}}"#
                }
                return try value(
                    #"{"kind":"desktopRestoreStatus","operationId":"\#(id)","status":"\#(completed ? "complete" : applied ? "pending" : "idle")","canRecover":\#(applied),"recoveryCopyRetained":\#(applied)\#(review)}"#
                )
            case "restorePrepareImport": return try value(#"{"kind":"desktopRestoreImport","importId":"\#(id)","maxBytes":\#(maximum)}"#)
            case "restoreImport":
                if refusesImport { throw DesktopBridgeReplyWaiter.Failure("This backup could not be read.") }
                return try value(
                    #"{"kind":"desktopRestoreImport","importId":"\#(id)","imported":true,"bytes":\#(bytes)}"#
                )
            case "restorePreview":
                if damaged { throw DesktopBridgeReplyWaiter.Failure("This backup could not be verified.") }
                sawCode = params["recoveryCode"] == .string("fictional recovery code")
                if needsCode,
                   !sawCode {
                    return try value(
                        #"{"kind":"desktopRestorePreview","importId":"\#(id)","status":"needs-recovery-code","needsRecoveryCode":true,"hasRecoveryEnvelope":true}"#
                    )
                }
                return try value(
                    #"""
                    {"kind":"desktopRestorePreview","importId":"\#(id)","status":"ready","needsRecoveryCode":false,
                     "hasRecoveryEnvelope":true,"protection":"encrypted-payloads","createdAt":"2026-01-10T10:00:00.000Z",
                     "confirmationId":"\#(String(repeating: "a", count: 64))","willCreateRecoveryCopy":true,
                     "willPauseModelRoles":true,"willPauseAutomaticDeletion":true,"summary":{"documents":3,"sources":1}}
                    """#
                )
            case "restoreApply":
                applied = true
                if cancelReplyAfterCommit { throw CancellationError() }
                return try value(
                    #"{"kind":"desktopRestoreResult","status":"committed","modelRolesPaused":true,"automaticDeletionPaused":true,"runtimeStopped":true,"recoveryCopyRetained":true,"sourcesPaused":1,"watchesPaused":0}"#
                )
            case "connect":
                completed = healthy
                return try value(
                    #"{"phase":"ready","mode":"home","encrypted":\#(healthy),"connection":{"url":"https://localhost:17601","token":"fixture-token"}}"#
                )
            case "restoreImportCancel": return .null
            default: throw DesktopBridgeReplyWaiter.Failure("Unexpected fixture command")
            }
        }

        private func value(_ json: String) throws -> BridgeValue {
            try JSONDecoder().decode(BridgeValue.self, from: Data(json.utf8))
        }
    }

    private func selection(_ fixture: Fixture) throws -> DesktopRestoreFileSelection {
        let path = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-restore-flow-\(UUID().uuidString).tar")
            .resolvingSymlinksInPath()
        let file = try PrivateSaveFile(url: path)
        try file.append(Data("inert selected archive fixture".utf8))
        try file.finish()
        addTeardownBlock { try? FileManager.default.removeItem(at: path) }
        let selected = try DesktopRestoreFileSelection.read(URL(fileURLWithPath: DesktopCanonicalPath.resolve(path.path)))
        fixture.bytes = selected.bytes
        return selected
    }

    private func idle(_ flow: DesktopRestoreBackupFlow) async {
        let deadline = ContinuousClock().now.advanced(by: .seconds(5))
        while flow.busy, ContinuousClock().now < deadline {
            await Task.yield()
        }
        XCTAssertFalse(flow.busy)
    }

    func testCommittedBackupNeverClaimsRestoredBeforeProtectedStartupAndPersistedVerification() async throws {
        let fixture = Fixture()
        let flow = DesktopRestoreBackupFlow(request: fixture.request)
        flow.begin()
        await idle(flow)
        try flow.select(selection(fixture))
        await idle(flow)
        XCTAssertNotNil(flow.preview?.confirmation)
        XCTAssertNil(flow.preview?.summary?.watches)
        flow.confirmReplacement = true
        flow.apply()
        await idle(flow)
        XCTAssertEqual(flow.outcome?.status, .committed)
        XCTAssertFalse(flow.startupVerified)
        flow.startAndVerify()
        await idle(flow)
        XCTAssertFalse(flow.startupVerified)
        XCTAssertNotNil(flow.error)
        fixture.healthy = true
        flow.startAndVerify()
        await idle(flow)
        XCTAssertTrue(flow.startupVerified)
        XCTAssertEqual(flow.status?.status, .complete)
    }

    func testAGoodBackupCanBeChosenAfterOneWasRefused() async throws {
        for (refuse, accept) in [
            ({ $0.damaged = true }, { $0.damaged = false }),
            ({ $0.refusesImport = true }, { $0.refusesImport = false }),
        ] as [((Fixture) -> Void, (Fixture) -> Void)] {
            let fixture = Fixture()
            let flow = DesktopRestoreBackupFlow(request: fixture.request)
            flow.begin()
            await idle(flow)
            refuse(fixture)
            try flow.select(selection(fixture))
            await idle(flow)
            XCTAssertNotNil(flow.error)
            XCTAssertNil(flow.preview)
            try await DesktopSnapshotRenderer.render(
                DesktopRestoreBackupView(flow: flow).environment(DesktopStore.preview()),
                name: "restore-backup-refused",
                size: CGSize(width: 720, height: 700)
            ) { view in
                let choose = try XCTUnwrap(DesktopAccessibilityDriver.elements(in: view).first {
                    $0.accessibilityIdentifier() == "restore-choose"
                })
                XCTAssertTrue(choose.isAccessibilityEnabled())
            }
            accept(fixture)
            fixture.calls = []
            try flow.select(selection(fixture))
            await idle(flow)
            XCTAssertNil(flow.error)
            XCTAssertNotNil(flow.preview?.confirmation)
            XCTAssertEqual(fixture.calls, ["restoreImportCancel", "restorePrepareImport", "restoreImport", "restorePreview"])
        }
    }

    func testABackupThatDoesNotFitSaysSoAndAnOldPlaceIsReplaced() async throws {
        let fixture = Fixture()
        fixture.maximum = 4
        let flow = DesktopRestoreBackupFlow(request: fixture.request)
        flow.begin()
        await idle(flow)
        try flow.select(selection(fixture))
        await idle(flow)
        XCTAssertEqual(
            flow.error, "There isn’t enough free space to open this backup. Free some space, then choose it again."
        )
        XCTAssertNil(flow.selected)
        XCTAssertFalse(fixture.calls.contains("restoreImport"))
        // Space was freed, so the next place is larger.
        fixture.maximum = 1_048_576
        fixture.calls = []
        try flow.select(selection(fixture))
        await idle(flow)
        XCTAssertNil(flow.error)
        XCTAssertNotNil(flow.preview?.confirmation)
        XCTAssertEqual(fixture.calls, ["restoreImportCancel", "restorePrepareImport", "restoreImport", "restorePreview"])

        let waited = DesktopRestoreBackupFlow(request: fixture.request)
        waited.begin()
        await idle(waited)
        waited.now = { ContinuousClock.now.advanced(by: DesktopRestoreBackupFlow.placeLasts) }
        fixture.calls = []
        try waited.select(selection(fixture))
        await idle(waited)
        XCTAssertNotNil(waited.preview?.confirmation)
        XCTAssertEqual(fixture.calls, ["restoreImportCancel", "restorePrepareImport", "restoreImport", "restorePreview"])
    }

    func testRecoveryCodeIsExplicitAndClearedOnSubmitAndCancellationDoesNotDeleteOriginal() async throws {
        let fixture = Fixture()
        fixture.needsCode = true
        let flow = DesktopRestoreBackupFlow(request: fixture.request)
        flow.begin()
        await idle(flow)
        let original = try selection(fixture)
        flow.select(original)
        await idle(flow)
        XCTAssertTrue(flow.preview?.needsRecoveryCode == true)
        XCTAssertFalse(flow.canApply)
        flow.recoveryCode = "fictional recovery code"
        flow.unlockOrReview()
        XCTAssertTrue(flow.recoveryCode.isEmpty)
        await idle(flow)
        XCTAssertTrue(fixture.sawCode)
        XCTAssertNotNil(flow.preview?.confirmation)
        await flow.cancel()
        XCTAssertTrue(FileManager.default.fileExists(atPath: original.path))
        XCTAssertNil(flow.slot)
        XCTAssertTrue(fixture.calls.contains("restoreImportCancel"))
    }
}
