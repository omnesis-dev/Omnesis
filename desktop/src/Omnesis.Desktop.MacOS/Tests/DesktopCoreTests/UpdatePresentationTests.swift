// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import XCTest

final class UpdatePresentationTests: XCTestCase {
    func testCodeCleanupTokenNeverBecomesAnUpdateOrRollbackConfirmation() throws {
        let token = String(repeating: "b", count: 64)
        let json = #"{"kind":"desktopUpdate","phase":"complete","currentVersion":"1.1.0","message":"Review app files","confirmationId":"\#(String(repeating: "a", count: 64))","codeCleanup":{"phase":"preview","confirmationId":"\#(token)","reclaimableBytes":1024,"removedBytes":0,"removedEpochs":0,"retainedEpochs":2}}"#
        let value = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
        XCTAssertNil(value.confirmation)
        XCTAssertEqual(value.codeCleanup?.confirmation, token)
        let negative = json.replacingOccurrences(of: "\"removedBytes\":0", with: "\"removedBytes\":-1")
        XCTAssertNil(try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(negative.utf8)).codeCleanup?.confirmation)
    }

    func testUpdateRepliesDoNotPretendToBeLibraryReadiness() throws {
        let json = #"{"version":1,"id":"update","ok":true,"result":{"kind":"desktopUpdate","phase":"verified","currentVersion":"1.0.0","targetVersion":"1.1.0","message":"Installer checked","confirmationId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}"#
        let envelope = try JSONDecoder().decode(BridgeEnvelope.self, from: Data(json.utf8))
        XCTAssertNil(envelope.result)
        XCTAssertEqual(envelope.update?.phase, .verified)
        XCTAssertNotNil(envelope.update?.confirmation)
    }

    func testUntrustedConfirmationAndUnknownPhaseRefuseActions() throws {
        let json = #"{"kind":"desktopUpdate","phase":"available","currentVersion":"1.0.0","message":"Update available","confirmationId":"not-a-bound-token"}"#
        let value = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
        XCTAssertNil(value.confirmation)
        XCTAssertThrowsError(try JSONDecoder().decode(
            DesktopUpdatePresentation.self,
            from: Data(json.replacingOccurrences(of: "available", with: "unknown-phase").utf8)
        ))
    }

    func testPlatformInteractionRetainsReceiptBindingAndMeasuredProgress() throws {
        let json = #"{"id":"platform","kind":"stageDesktopInstaller","receiptId":"fixture-receipt","oldEpoch":"old","candidateEpoch":"candidate","artifactSha256":"digest"}"#
        let value = try JSONDecoder().decode(RuntimeInteraction.self, from: Data(json.utf8))
        XCTAssertEqual(value.payload["receiptId"], .string("fixture-receipt"))
        XCTAssertEqual(value.payload["candidateEpoch"], .string("candidate"))
    }

    func testEachUpdateStateOffersAtMostOneStepAndOnlyWithItsConfirmation() throws {
        let token = String(repeating: "a", count: 64)
        func action(_ phase: String, _ confirmation: String? = nil) throws -> DesktopUpdateAction? {
            let id = confirmation.map { #","confirmationId":"\#($0)""# } ?? ""
            let json = #"{"kind":"desktopUpdate","phase":"\#(phase)","currentVersion":"1.0.0","targetVersion":"1.1.0","message":"m"\#(id)}"#
            return try DesktopUpdateAction(JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8)))
        }
        XCTAssertEqual(try action("application-replaced")?.command, "updateApplyCurrent")
        XCTAssertEqual(try action("application-replaced")?.title, "Try Again")
        XCTAssertEqual(try action("available", token)?.command, "updateApply")
        XCTAssertEqual(try action("available", token)?.title, "Update to 1.1.0")
        XCTAssertEqual(try action("verified", token)?.confirmation, token)
        XCTAssertEqual(try action("candidate-started", token)?.command, "updateFinish")
        for phase in ["available", "verified", "candidate-started"] {
            XCTAssertNil(try action(phase), "\(phase) needs the runtime's confirmation")
        }
        for phase in ["application-older", "idle", "stopping", "backed-up", "installer-opened", "complete", "recovery-required", "resumed"] {
            XCTAssertNil(try action(phase, token), "\(phase) offers no update step")
        }
    }

    func testOnlyAnAvailableRecoveryOffersGoBack() throws {
        let token = String(repeating: "a", count: 64)
        for (phase, recovery, allowed) in [
            ("installer-opened", "resume", true),
            ("complete", "snapshot", true),
            ("candidate-started", "none", false),
            ("complete", "none", false),
        ] {
            let json = #"{"kind":"desktopUpdate","phase":"\#(phase)","currentVersion":"1.0.0","message":"m","confirmationId":"\#(token)","recovery":"\#(recovery)"}"#
            let value = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
            XCTAssertEqual(value.canGoBack, allowed)
        }
    }

    func testProgressNamesEachStepAndCountsTheDownload() throws {
        XCTAssertEqual(DesktopUpdateProgress(["stage": .string("pause")])?.description, "Pausing collection…")
        XCTAssertEqual(DesktopUpdateProgress(["stage": .string("backup")])?.description, "Backing up your library…")
        XCTAssertEqual(DesktopUpdateProgress(["stage": .string("switch")])?.stage, .switchVersion)
        let download = DesktopUpdateProgress(["stage": .string("download"), "bytes": .number(1_000_000), "totalBytes": .number(4_000_000)])
        XCTAssertEqual(download?.bytes, 1_000_000)
        XCTAssertTrue(download?.description.hasPrefix("Downloaded") == true)
        XCTAssertEqual(download?.download?.bytes, 1_000_000)
        XCTAssertEqual(download?.download?.total, 4_000_000)
        XCTAssertNil(DesktopUpdateProgress(["stage": .string("download"), "bytes": .number(1)])?.download, "A bar needs the whole size")
        XCTAssertNil(DesktopUpdateProgress(["stage": .string("verify"), "totalBytes": .number(4)])?.download)
        XCTAssertEqual(DesktopUpdateProgress(["stage": .string("download")])?.description, "Downloading the new version…")
        XCTAssertNil(DesktopUpdateProgress(["stage": .string("unknown")]))
        XCTAssertNil(DesktopUpdateProgress(["bytes": .number(1)]))
        XCTAssertNil(DesktopUpdateProgress(["stage": .string("download"), "bytes": .number(-1)])?.bytes)
    }

    func testAStartedUpdateFinishesByItselfOnceWhenTheLibraryIsReady() throws {
        let token = String(repeating: "a", count: 64)
        let json = #"{"kind":"desktopUpdate","phase":"candidate-started","currentVersion":"1.0.0","targetVersion":"1.1.0","message":"m","confirmationId":"\#(token)"}"#
        let started = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
        XCTAssertEqual(DesktopUpdateAutomation.finishConfirmation(started, libraryReady: true, attempted: nil), token)
        XCTAssertNil(DesktopUpdateAutomation.finishConfirmation(started, libraryReady: false, attempted: nil))
        XCTAssertNil(DesktopUpdateAutomation.finishConfirmation(started, libraryReady: true, attempted: token), "Once per prepared update")
        let complete = try JSONDecoder().decode(
            DesktopUpdatePresentation.self,
            from: Data(json.replacingOccurrences(of: "candidate-started", with: "complete").utf8)
        )
        XCTAssertNil(DesktopUpdateAutomation.finishConfirmation(complete, libraryReady: true, attempted: nil))
    }

    func testSameVersionReplacementOffersARecoveryActionWithoutVersionOrBackupWarnings() throws {
        let json = #"{"kind":"desktopUpdate","phase":"application-replaced","currentVersion":"1.0.0","targetVersion":"1.0.0","message":"m"}"#
        let update = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
        XCTAssertEqual(update.heldTitle, "Finish updating Omnesis")
        XCTAssertFalse(try XCTUnwrap(update.heldDetail).contains("backup"))
        XCTAssertEqual(DesktopUpdateAction(update)?.command, "updateApplyCurrent")
        XCTAssertNil(DesktopUpdateAutomation.finishConfirmation(update, libraryReady: true, attempted: nil))
    }

    func testOnlyAHeldLibraryNeedsAnUpdateTitle() throws {
        let json = #"{"kind":"desktopUpdate","phase":"application-replaced","currentVersion":"1.0.0","targetVersion":"1.1.0","message":"m"}"#
        let held = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.utf8))
        XCTAssertEqual(held.heldTitle, "Finish updating Omnesis")
        XCTAssertNotNil(held.heldDetail)
        let idle = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(json.replacingOccurrences(of: "application-replaced", with: "idle").utf8))
        XCTAssertNil(idle.heldTitle)
        let failed = json.replacingOccurrences(of: "application-replaced", with: "recovery-required")
        let stopped = try JSONDecoder().decode(DesktopUpdatePresentation.self, from: Data(failed.utf8))
        XCTAssertEqual(stopped.heldTitle, "The update didn’t finish")
        XCTAssertEqual(stopped.heldDetail, "Go back to the previous version to keep using your library.")
    }
}
