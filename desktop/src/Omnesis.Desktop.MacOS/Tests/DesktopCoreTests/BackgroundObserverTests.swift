// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import DesktopCore
import Foundation
import XCTest

final class BackgroundObserverTests: XCTestCase {
    override class func setUp() {
        super.setUp()
        DesktopCoreLifecycleObserver.registerAfterBackgroundObserverSetup()
    }

    @MainActor
    func testStartupRepairHasTypedApprovalAndUnavailableStates() {
        XCTAssertEqual(DesktopBackgroundObserver.startupBlock(approvalRequired: true), .approvalRequired)
        XCTAssertEqual(DesktopBackgroundObserver.startupBlock(approvalRequired: false), .helperUnavailable)
    }

    @MainActor
    func testExitOfPreviousHelperRetriesHandshakeOnceWithFreshOwner() async throws {
        var attempts = 0
        let epoch = String(repeating: "a", count: 64)
        let binding = DesktopBackgroundLaunchProtocol.Binding(
            configDirHash: epoch, instance: "desktop-" + epoch.prefix(16), secretService: "dev.omnesis.desktop." + epoch
        )
        let request = DesktopBackgroundLaunchProtocol.Request(action: .hello, binding: binding, expectedEpoch: epoch)
        let reply = try await DesktopBackgroundObserver.authenticatedReply(
            open: { attempts += 1
                return attempts
            },
            exited: { $0 == 1 },
            hello: {
                if $0 == 1 { throw DesktopBackgroundPeerTrust.Failure.untrustedPeer }
                return .init(request: request, epoch: epoch, state: .epochMismatch)
            },
            shutdownBudget: { _ in .zero }
        )
        XCTAssertEqual(attempts, 2)
        XCTAssertThrowsError(try DesktopBackgroundObserver.requireOwnedOrigin(reply)) { error in
            XCTAssertEqual(error as? DesktopBackgroundObserver.StartupBlock, .ownerMismatch)
        }
    }

    @MainActor
    func testNoRetryWhileUnverifiedHelperLivesAndNoThirdAttemptIfSuccessorFailsTrust() async {
        for terminated in [false, true] {
            var attempts = 0
            do {
                _ = try await DesktopBackgroundObserver.authenticatedReply(
                    open: { attempts += 1
                        return attempts
                    },
                    exited: { _ in terminated },
                    hello: { _ in throw DesktopBackgroundPeerTrust.Failure.untrustedPeer },
                    shutdownBudget: { _ in .zero }
                )
                XCTFail("An unverified helper must never establish ownership")
            } catch DesktopBackgroundPeerTrust.Failure.untrustedPeer {
                XCTAssertEqual(attempts, terminated ? 2 : 1)
            } catch { XCTFail("Unexpected error: \(error)") }
        }
    }

    @MainActor
    func testCancelledWaitNeverOpensAReplacement() async {
        var attempts = 0
        let task = Task { @MainActor in
            try await DesktopBackgroundObserver.authenticatedReply(
                open: { attempts += 1
                    return attempts
                },
                exited: { _ in false },
                hello: { _ in throw DesktopBackgroundSocket.Failure.invalidFrame },
                shutdownBudget: { _ in
                    withUnsafeCurrentTask { $0?.cancel() }
                    return .seconds(85)
                }
            )
        }
        do { _ = try await task.value
            XCTFail("Cancellation must interrupt the drain wait")
        } catch is CancellationError { XCTAssertEqual(attempts, 1) }
        catch { XCTFail("Unexpected error: \(error)") }
    }

    @MainActor
    func testMissingHelperReturnsNativeRepairFailureBeforeOpeningAnApplication() async {
        let absent = FileManager.default.temporaryDirectory.appendingPathComponent("missing-owned-helper-\(UUID().uuidString).app")
        do {
            try await DesktopBackgroundObserver.ensureRunning(appBundle: absent)
            XCTFail("An absent embedded helper cannot satisfy native startup")
        } catch let failure as DesktopBackgroundObserver.StartupBlock {
            XCTAssertEqual(failure, .helperUnavailable)
        } catch { XCTFail("Missing helper must return the typed native repair state") }
    }

    @MainActor
    func testAuthenticatedHelloMismatchIsRecoveryOnlyAndIdleIsNotDaemonReadiness() throws {
        XCTAssertNoThrow(try DesktopBackgroundObserver.requireMatchingOwner(.helperIdle))
        XCTAssertNoThrow(try DesktopBackgroundObserver.requireMatchingOwner(.daemonOwned))
        for state in [DesktopBackgroundLaunchProtocol.State.scopeMismatch, .epochMismatch] {
            XCTAssertThrowsError(try DesktopBackgroundObserver.requireMatchingOwner(state)) {
                XCTAssertEqual($0 as? DesktopBackgroundObserver.StartupBlock, .ownerMismatch)
            }
        }
        XCTAssertThrowsError(try DesktopBackgroundObserver.requireMatchingOwner(.originRequired)) {
            XCTAssertEqual($0 as? DesktopBackgroundObserver.StartupBlock, .originRequired)
        }
        for state in [DesktopBackgroundLaunchProtocol.State.lifecycleBlocked, .ownerUnavailable] {
            XCTAssertThrowsError(try DesktopBackgroundObserver.requireMatchingOwner(state)) {
                XCTAssertEqual($0 as? DesktopBackgroundObserver.StartupBlock, .helperUnavailable)
            }
        }
    }

    @MainActor
    func testOlderEvidenceCannotClearAConcurrentMissingOriginObservation() throws {
        let epoch = String(repeating: "a", count: 64)
        let binding = DesktopBackgroundLaunchProtocol.Binding(
            configDirHash: epoch,
            instance: "desktop-" + String(repeating: "b", count: 16),
            secretService: "dev.omnesis.desktop." + String(repeating: "b", count: 64)
        )
        let request = DesktopBackgroundLaunchProtocol.Request(action: .hello, binding: binding, expectedEpoch: epoch)
        let evidence = DesktopBackgroundApplicationOrigin.Evidence(
            state: .verified,
            codeEpoch: epoch,
            originEpoch: epoch,
            presentation: .installedOrigin,
            installation: .current
        )
        let stale = DesktopBackgroundLaunchProtocol.Reply(
            request: request,
            epoch: epoch,
            state: .helperIdle,
            applicationOwnership: evidence,
            originStatus: .init(state: .unavailable)
        )
        XCTAssertThrowsError(try DesktopBackgroundObserver.requireOwnedOrigin(stale)) {
            XCTAssertEqual($0 as? DesktopBackgroundObserver.StartupBlock, .originRequired)
        }
        let current = DesktopBackgroundLaunchProtocol.Reply(
            request: request,
            epoch: epoch,
            state: .helperIdle,
            applicationOwnership: evidence,
            originStatus: .init(state: .verified)
        )
        XCTAssertNoThrow(try DesktopBackgroundObserver.requireOwnedOrigin(current))
    }

    func testOnlyActualTrashDescendantsRetireTheApplication() {
        let trash = URL(fileURLWithPath: "/example/.Trash", isDirectory: true)
        XCTAssertTrue(DesktopApplicationLocation.isInTrash(URL(fileURLWithPath: "/example/.Trash/Omnesis.app"), trash: trash))
        XCTAssertFalse(DesktopApplicationLocation.isInTrash(URL(fileURLWithPath: "/example/.Trash-copy/Omnesis.app"), trash: trash))
        XCTAssertFalse(DesktopApplicationLocation.isInTrash(URL(fileURLWithPath: "/Applications/Omnesis.app"), trash: trash))
        XCTAssertFalse(DesktopApplicationLocation.isInTrash(URL(fileURLWithPath: "/example/Other/Omnesis.app"), trash: trash))
    }

    @MainActor
    func testNearbyMetadataCannotEstablishObserverStartupOwnership() {
        XCTAssertThrowsError(try DesktopBackgroundObserver.requireMatchingOwner(.nearbySnapshot)) { error in
            XCTAssertEqual(error as? DesktopBackgroundObserver.StartupBlock, .helperUnavailable)
        }
    }
}
