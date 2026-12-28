// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CryptoKit
import Darwin
@testable import DesktopCore
import Foundation
import XCTest

final class DataUsageLeaseTests: XCTestCase {
    private static let retentionLock = NSLock()
    private static var retainedFixtures: [DataUsageLeaseTests] = []
    private var exclusiveOperationJournal: DesktopFixturePhaseJournal?
    private var exclusiveObservationSelected = false
    private var exclusiveObservationRefused = false
    private var home: URL!
    private var processes: [Process] = []
    private var capturedReaders: [(FileHandle, Capture)] = []
    private var sockets: [String] = []
    private var scope: DesktopDataUsageLease.Scope!
    private var operationId: String!
    private var runtime: URL!
    private var fixtureNode: URL!
    private var catalogChildren: [(CatalogFixtureChild, String)] = []
    private var uncertainChildRegistration = false
    private var setupMilliseconds = 0
    private var parentObservation: DesktopOwnedUIObservation?
    private var parentObservationToken: DesktopOwnedUIObservation.Token?
    /// Unknown child/resource retirement retains exact pipes; a PID grants no later signal authority.
    private var unconfirmedIsolationProbes: [(pid: Int32, pipe: Pipe)] = []

    private static let phaseJournal: DesktopFixturePhaseJournal? = {
        var checkout = URL(fileURLWithPath: #filePath)
        for _ in 0 ..< 4 {
            checkout.deleteLastPathComponent()
        }
        return try? DesktopFixturePhaseJournal(checkout: checkout)
    }()

    private static func phase(_ name: StaticString) {
        if let phase = DesktopFixturePhaseJournal.Phase(rawValue: String(describing: name)) {
            phaseJournal?.record(phase)
        }
    }

    static func observesExclusiveOperation(_ name: String) -> Bool {
        switch DesktopCoreLifecycleMetadata.normalize(name) {
        case "DataUsageLeaseTests.testExclusiveDescriptorSurvivesOperationParentKillThroughWorkerMapping",
             "DataUsageLeaseTests.testControllerDoesNotDeadlockItsOwnExclusiveErase",
             "DataUsageLeaseTests.testExclusiveDataDescriptorCannotScrubEnvironmentAndEnterBackgroundControl": true
        default: false
        }
    }

    private func prepareExclusiveOperationJournal() {
        guard Self.observesExclusiveOperation(name) else { return }
        exclusiveObservationSelected = true
        do {
            var checkout = URL(fileURLWithPath: #filePath)
            for _ in 0 ..< 4 {
                checkout.deleteLastPathComponent()
            }
            let canonical = try DesktopCanonicalPath.resolve(checkout.path)
            exclusiveOperationJournal = try DesktopFixturePhaseJournal(checkout: URL(fileURLWithPath: canonical, isDirectory: true))
        } catch { refuseExclusiveObservation() }
    }

    private func refuseExclusiveObservation() {
        guard !exclusiveObservationRefused else { return }
        exclusiveObservationRefused = true
        // Best effort, fixed metadata only; observation never changes the functional test.
        let bytes = Array("exclusive-operation-observation=refused\n".utf8)
        _ = bytes.withUnsafeBytes { Darwin.write(STDERR_FILENO, $0.baseAddress, $0.count) }
    }

    private func exclusivePhase(_ phase: DesktopFixturePhaseJournal.Phase) {
        guard exclusiveObservationSelected, !exclusiveObservationRefused else { return }
        guard exclusiveOperationJournal?.record(phase) == true else {
            refuseExclusiveObservation()
            return
        }
    }

    private func exclusiveCleanupPhase(_ phase: CatalogFixtureChild.CleanupPhase) {
        switch phase {
        case .parentWaitEnter: exclusivePhase(.exclusiveParentWaitEnter)
        case .parentWaitReturned: exclusivePhase(.exclusiveParentWaitReturned)
        case .parentJoinEnter: exclusivePhase(.exclusiveParentJoinEnter)
        case .parentJoinReturned: exclusivePhase(.exclusiveParentJoinReturned)
        case .workerWaitEnter: exclusivePhase(.exclusiveWorkerWaitEnter)
        case .workerWaitReturned: exclusivePhase(.exclusiveWorkerWaitReturned)
        case .socketExitEnter: exclusivePhase(.exclusiveSocketExitEnter)
        case .socketExitReturned: exclusivePhase(.exclusiveSocketExitReturned)
        }
    }

    override func setUpWithError() throws {
        prepareExclusiveOperationJournal()
        exclusivePhase(.exclusiveSetupEnter)
        if let selected = DesktopOwnedUIObservation.dataParentSelection(name) {
            // Capture this process now, but admit no sample until the Node sampler joins.
            parentObservation = DesktopOwnedUIObservation(selected)
        }
        Self.phase("setup-enter")
        // macOS per-user temporary paths can exceed sockaddr_un.sun_path with a fixture suffix.
        home = URL(fileURLWithPath: "/tmp", isDirectory: true).appendingPathComponent("omnesis-data-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        home = try URL(fileURLWithPath: DesktopCanonicalPath.resolve(home.path), isDirectory: true)
        let config = home.appendingPathComponent("library", isDirectory: true)
        for path in [config, URL(fileURLWithPath: config.path + ".bootstrap", isDirectory: true)] {
            try FileManager.default.createDirectory(at: path, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        }
        let identity = hash(Data(config.path.utf8))
        scope = DesktopDataUsageLease.Scope(
            configDir: config.path,
            instance: "desktop-" + String(identity.prefix(16)),
            secretService: "dev.omnesis.desktop." + identity
        )
        operationId = UUID().uuidString.lowercased()
        try write(
            ["version": 3, "owner": "omnesis-desktop", "instance": scope.instance, "secretService": scope.secretService],
            to: URL(fileURLWithPath: scope.configDir + ".bootstrap/process-authority.json")
        )
        try write([
            "version": 1,
            "owner": "omnesis-desktop",
            "instance": scope.instance,
            "secretService": scope.secretService,
            "phase": "configured",
            "processAuthorityVersion": 3,
        ], to: config.appendingPathComponent("desktop-install.json"))
        Self.phase("setup-returned")
        exclusivePhase(.exclusiveSetupReturned)
    }

    override func tearDown() async throws {
        exclusivePhase(.exclusiveTeardownEnter)
        parentObservation?.record(.dataTeardown, .entered)
        Self.phase("teardown-enter")
        var readersRetired = false
        var observerJoined = parentObservation == nil
        defer {
            if DesktopOwnedUIObservation.requiresFixtureRetention(readersRetired: readersRetired, observerJoined: observerJoined) {
                Self.retentionLock.withLock { Self.retainedFixtures.append(self) }
            }
        }
        var untrackedSockets: [String] = []
        do {
            guard !uncertainChildRegistration else {
                XCTFail("Child ownership registration is uncertain; the owned fixture was retained")
                throw TestFailure.fixture
            }
            var physicallyDrained = Set<String>()
            for (child, socket) in catalogChildren {
                do {
                    exclusivePhase(.exclusiveTeardownChildEnter)
                    try await child
                        .cleanup(observe: exclusiveObservationSelected ? exclusiveCleanupPhase : nil) { try self.sendExit(socket) }
                    exclusivePhase(.exclusiveTeardownChildReturned)
                    physicallyDrained.insert(socket)
                } catch {
                    XCTFail("Catalog child drain is uncertain; the owned fixture was retained")
                    throw error
                }
            }
            Self.phase("catalog-joined")
            untrackedSockets = sockets.filter { !physicallyDrained.contains($0) }
            for path in untrackedSockets {
                exclusivePhase(.exclusiveTeardownSocketExitEnter)
                try? sendExit(path)
                exclusivePhase(.exclusiveTeardownSocketExitReturned)
            }
            for process in processes {
                exclusivePhase(.exclusiveTeardownProcessEnter)
                let wasRunning = process.isRunning
                if wasRunning {
                    guard kill(process.processIdentifier, SIGKILL) == 0 || errno == ESRCH else {
                        throw TestFailure.diagnostics("Owned process cleanup refused; readers retained")
                    }
                }
                parentObservation?.record(.dataProcessJoin, .entered)
                Self.phase("process-join-enter")
                if wasRunning {
                    exclusivePhase(.exclusiveTeardownProcessJoinEnter)
                    try Task.checkCancellation()
                    try await CatalogFixtureChild.Drain().waitForParent { !process.isRunning }
                    try Task.checkCancellation()
                    exclusivePhase(.exclusiveTeardownProcessJoinReturned)
                }
                // These exact objects were launched or observed running. Foundation's
                // termination metadata is their exit receipt once isRunning is false.
                _ = (status: process.terminationStatus, reason: process.terminationReason)
                Self.phase("process-join-returned")
                parentObservation?.record(.dataProcessJoin, .returned)
                exclusivePhase(.exclusiveTeardownProcessReturned)
            }
            parentObservation?.record(.dataReaderRetirement, .entered)
            exclusivePhase(.exclusiveReadersEnter)
            try closeCapturedReadersAfterJoin()
            exclusivePhase(.exclusiveReadersReturned)
            readersRetired = true
            Self.phase("readers-retired")
            parentObservation?.record(.dataReaderRetirement, .returned)
        } catch {
            exclusivePhase(.exclusiveObserverCloseEnter)
            observerJoined = await closeParentObservation()
            exclusivePhase(.exclusiveObserverCloseReturned)
            if !observerJoined {
                XCTFail("Parent observation cleanup is unconfirmed; the original fixture failure and exact owner are retained")
            }
            throw error
        }
        exclusivePhase(.exclusiveObserverCloseEnter)
        observerJoined = await closeParentObservation()
        exclusivePhase(.exclusiveObserverCloseReturned)
        guard observerJoined else {
            throw TestFailure.diagnostics("Parent observation cleanup is unconfirmed; exact readers and fixture retained")
        }
        processes.removeAll()
        catalogChildren.removeAll()
        // Untracked commands still use their socket as the legacy exit acknowledgement.
        // Tracked children have stronger physical join/incarnation-gone proof above; TERM can
        // leave their owned Unix entry, which the private home removal retires afterward.
        exclusivePhase(.exclusiveTeardownSocketsEnter)
        let deadline = Date().addingTimeInterval(5)
        while untrackedSockets.contains(where: { FileManager.default.fileExists(atPath: $0) }), Date() < deadline {
            usleep(10000)
        }
        for path in untrackedSockets {
            XCTAssertFalse(FileManager.default.fileExists(atPath: path), "Owned data-use child did not drain")
        }
        exclusivePhase(.exclusiveTeardownSocketsReturned)
        exclusivePhase(.exclusiveHomeRemoveEnter)
        try FileManager.default.removeItem(at: home)
        exclusivePhase(.exclusiveHomeRemoveReturned)
        exclusivePhase(.exclusiveTeardownReturned)
    }

    private func armParentObservationAfterNodePublication() {
        guard let parentObservation, parentObservationToken == nil else { return }
        parentObservationToken = parentObservation.begin(.dataNodeCleanup)
        parentObservation.record(.dataSamplePublished, .returned)
    }

    private func closeParentObservation() async -> Bool {
        guard let parentObservation else { return true }
        if let parentObservationToken { parentObservation.end(parentObservationToken) }
        let joined = await parentObservation.close()
        if joined {
            parentObservationToken = nil
            self.parentObservation = nil
        }
        return joined
    }

    func testFailedLaunchKeepsBothReadersOwnedUntilExplicitRetirement() throws {
        runtime = home.appendingPathComponent("missing-fixture-runtime", isDirectory: true)
        XCTAssertThrowsError(try start([]))
        XCTAssertTrue(processes.isEmpty)
        XCTAssertEqual(capturedReaders.count, 2)
        let retained = capturedReaders
        for (_, capture) in retained {
            XCTAssertFalse(capture.readerClosed)
        }
        try closeCapturedReadersAfterJoin()
        XCTAssertTrue(capturedReaders.isEmpty)
        for (reader, capture) in retained {
            XCTAssertNil(reader.readabilityHandler)
            XCTAssertTrue(capture.readerClosed)
        }
    }

    func testOwnedDataPipeDrainedWhileWriterOpenRemainsReadableThroughLaterBytesAndEOF() throws {
        let pipe = Pipe(), capture = Capture()
        let reader = pipe.fileHandleForReading
        let original = fcntl(reader.fileDescriptor, F_GETFL)
        guard original >= 0 else { throw POSIXError(.EIO) }
        defer { try? pipe.fileHandleForWriting.close() }
        try installCaptures([(reader, capture)])
        let configured = fcntl(reader.fileDescriptor, F_GETFL)
        // Refuse before a manual no-byte read if the enforced precondition regresses.
        guard configured >= 0, configured & O_NONBLOCK != 0 else {
            XCTFail("The exact live reader must be nonblocking before an empty receive")
            return
        }
        XCTAssertEqual(configured & ~O_NONBLOCK, original & ~O_NONBLOCK)
        capture.receive(reader)
        XCTAssertEqual(capture.text, "")
        XCTAssertEqual(capture.readStatus, "ok")
        XCTAssertFalse(capture.reachedEOF, "A live writer with no bytes is not EOF")
        XCTAssertNotNil(reader.readabilityHandler)
        let marker = "later-ready\n"
        try pipe.fileHandleForWriting.write(contentsOf: Data(marker.utf8))
        capture.receive(reader)
        XCTAssertEqual(capture.text, marker)
        capture.receive(reader)
        XCTAssertEqual(capture.text, marker)
        XCTAssertEqual(capture.readStatus, "ok")
        XCTAssertFalse(capture.reachedEOF, "Draining all current bytes must leave future reads enabled")
        XCTAssertNotNil(reader.readabilityHandler)
        try pipe.fileHandleForWriting.close()
        capture.receive(reader)
        XCTAssertTrue(capture.reachedEOF)
        XCTAssertNil(reader.readabilityHandler)
        XCTAssertFalse(capture.readerClosed)
        XCTAssertLessThanOrEqual(capture.text.utf8.count, 8192)
        XCTAssertLessThanOrEqual(capture.pendingCount, 4096)
        try closeCapturedReadersAfterJoin()
        XCTAssertTrue(capture.readerClosed)
        try closeCapturedReadersAfterJoin()
        XCTAssertEqual(capture.text, marker)
    }

    func testOwnedPipeEOFDisarmsItsHandlerBeforePublishingEOFAndKeepsCaptureBounded() async throws {
        let pipe = Pipe(), capture = Capture()
        try installCaptures([(pipe.fileHandleForReading, capture)])
        defer { try? pipe.fileHandleForWriting.close() }
        XCTAssertNotNil(pipe.fileHandleForReading.readabilityHandler)
        try pipe.fileHandleForWriting.write(contentsOf: Data(String(repeating: "x", count: 12000).utf8))
        try pipe.fileHandleForWriting.close()
        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        while !capture.reachedEOF, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        guard capture.reachedEOF, ContinuousClock.now < deadline else {
            XCTFail("The owned pipe must observe EOF and unregister its handler before its fixed deadline")
            return
        }
        XCTAssertNil(pipe.fileHandleForReading.readabilityHandler)
        XCTAssertEqual(capture.text.count, 8192)
        XCTAssertEqual(capture.pendingCount, 4096)
        XCTAssertFalse(capture.readerClosed, "EOF cancels observation; the owner closes the reader after child joins")
    }

    func testReadinessTimingKeepsOnlyBoundedFixedRelativePhases() {
        let capture = Capture()
        capture
            .append(
                Data(
                    "fixture-stage:catalog-child-enter\nfixture-uptime:catalog-child-enter:12\nfixture-uptime:unknown:77\nfixture-stage:unknown\nfixture-uptime:catalog-listening:60001\nfixture-stage:catalog-listening\n"
                        .utf8
                )
            )
        XCTAssertTrue(capture.timingSummary.contains("catalog-child-enter:emitted=12,arrived="))
        XCTAssertTrue(capture.timingSummary.contains("catalog-listening:emitted=unknown,arrived="))
        XCTAssertFalse(capture.timingSummary.contains("60001"))
        XCTAssertFalse(capture.timingSummary.contains("unknown:emitted"))
    }

    func testReadinessStackFactsNeverExposeUnknownContentAndEnforceBound() {
        let facts = DesktopReadinessFailureDiagnostic
            .stackFacts(Data("dyld node::Start SSL_read SecTrustEvaluate mach_msg private-fixture-secret /private/unknown".utf8))
        XCTAssertTrue(facts.contains("dyldMention=true"))
        XCTAssertTrue(facts.contains("nodeMention=true"))
        XCTAssertTrue(facts.contains("tlsMention=true"))
        XCTAssertTrue(facts.contains("securityMention=true"))
        XCTAssertTrue(facts.contains("kernelMention=true"))
        XCTAssertFalse(facts.contains("private-fixture-secret"))
        XCTAssertFalse(facts.contains("/private/unknown"))
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.stackFacts(Data("unknown-only-secret".utf8)).contains("unknown-only-secret"))
        XCTAssertEqual(
            DesktopReadinessFailureDiagnostic.stackFacts(Data(
                repeating: 0,
                count: DesktopReadinessFailureDiagnostic.maximumStackBytes + 1
            )),
            "bounded=false"
        )
    }

    func testReadinessSamplerPolicyRefusesChangedIdentityImageAndBounds() throws {
        let identity = try DesktopBackgroundProcessIdentity.read(getpid())
        let node = URL(fileURLWithPath: "/invented/owned/node")
        let target = DesktopReadinessFailureDiagnostic.Target(identity: identity, node: node)
        XCTAssertTrue(DesktopReadinessFailureDiagnostic.verifies(target, identity: identity, image: node.path))
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.verifies(target, identity: nil, image: node.path))
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.verifies(target, identity: identity, image: "/invented/foreign/node"))
        let changed = DesktopBackgroundProcessIdentity(
            pid: identity.pid,
            parent: identity.parent,
            startedSeconds: identity.startedSeconds + 1,
            startedMicroseconds: identity.startedMicroseconds
        )
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.verifies(target, identity: changed, image: node.path))
        XCTAssertNil(DesktopReadinessFailureDiagnostic.refusal(bytes: 32, elapsed: .seconds(1), ownedFile: true))
        XCTAssertEqual(
            DesktopReadinessFailureDiagnostic
                .refusal(bytes: 32, elapsed: DesktopReadinessFailureDiagnostic.samplerDeadline, ownedFile: true),
            "deadline"
        )
        XCTAssertEqual(
            DesktopReadinessFailureDiagnostic
                .refusal(bytes: Int64(DesktopReadinessFailureDiagnostic.maximumStackBytes + 1), elapsed: .seconds(1), ownedFile: true),
            "oversize"
        )
        XCTAssertEqual(DesktopReadinessFailureDiagnostic.refusal(bytes: 32, elapsed: .seconds(1), ownedFile: false), "file-refused")
    }

    @MainActor
    func testReadinessSamplerRefusesActualNonNodeIdentityBeforeSpawning() async throws {
        let target = try DesktopReadinessFailureDiagnostic.Target(
            identity: DesktopBackgroundProcessIdentity.read(getpid()),
            node: URL(fileURLWithPath: "/invented/owned/node")
        )
        let result = await DesktopReadinessFailureDiagnostic.sample(target)
        XCTAssertEqual(result, "result=identity-refused")
    }

    func testSamplerLifecycleKnownRefusalCannotDisableOwnedChildCleanup() throws {
        let identity = try DesktopBackgroundProcessIdentity.read(getpid())
        let cases: [(DesktopBackgroundProcessIdentity?, DesktopBackgroundProcessIdentity?, String?)] = [
            (nil, identity, "/usr/bin/sample"),
            (identity, nil, "/usr/bin/sample"),
            (identity, identity, "/invented/other"),
        ]
        for (initial, observed, image) in cases {
            let verified = DesktopReadinessFailureDiagnostic.verifiesSampler(initial: initial, current: observed, image: image)
            XCTAssertFalse(verified)
            var lifecycle = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
            XCTAssertEqual(lifecycle.advance(.running, elapsed: .zero, refused: !verified), .terminate)
            XCTAssertEqual(lifecycle.advance(.running, elapsed: .milliseconds(999), refused: !verified), .wait)
            XCTAssertEqual(lifecycle.advance(.running, elapsed: .seconds(1), refused: !verified), .kill)
            XCTAssertEqual(lifecycle.advance(.joined, elapsed: .milliseconds(1010), refused: !verified), .joined)
            XCTAssertEqual(
                lifecycle.advance(.running, elapsed: DesktopReadinessFailureDiagnostic.samplerAbandonment, refused: !verified),
                .finished
            )
        }
        let budget = DesktopReadinessFailureDiagnostic.samplerDeadline
        var deadline = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
        XCTAssertEqual(deadline.advance(.running, elapsed: budget - .milliseconds(1), refused: false), .wait)
        XCTAssertEqual(deadline.advance(.running, elapsed: budget, refused: false), .terminate)
        XCTAssertEqual(deadline.advance(.running, elapsed: budget + .seconds(1), refused: false), .kill)
        XCTAssertEqual(
            deadline.advance(.running, elapsed: DesktopReadinessFailureDiagnostic.samplerAbandonment, refused: false),
            .unconfirmed
        )
        XCTAssertTrue(deadline.finished)
        XCTAssertTrue(DesktopReadinessFailureDiagnostic.permitsSoleWaiter(defaultHandler: true, autoReaps: false))
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.permitsSoleWaiter(defaultHandler: false, autoReaps: false))
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.permitsSoleWaiter(defaultHandler: true, autoReaps: true))
    }

    func testSamplerReceiptDistinguishesMatchingMetadataFromStoredBindingAndLatchesRefusal() {
        let identity = DesktopBackgroundProcessIdentity(pid: 42, parent: 7, startedSeconds: 1, startedMicroseconds: 2)
        var acquisition = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(
            parent: 7, firstIdentity: identity, firstImage: "/usr/bin/sample"
        )
        var receipt = DesktopReadinessFailureDiagnostic.SamplerReceipt()
        receipt.iteration(.milliseconds(1), bound: acquisition.binding != nil, elapsed: .milliseconds(30), reason: nil)
        XCTAssertEqual(receipt.firstBindingMs, -1)
        acquisition.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: .milliseconds(40))
        receipt.iteration(.milliseconds(2), bound: acquisition.binding != nil, elapsed: .milliseconds(40), reason: nil)
        let budget = DesktopReadinessFailureDiagnostic.samplerDeadline
        acquisition.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: budget)
        receipt.iteration(.milliseconds(3), bound: acquisition.binding != nil, elapsed: budget, reason: acquisition.refusal)
        receipt.iteration(.milliseconds(1), bound: false, elapsed: budget + .seconds(1), reason: "cancelled")
        XCTAssertEqual(receipt.firstBindingMs, 40)
        XCTAssertEqual(receipt.firstRefusalMs, DesktopReadinessFailureDiagnostic.SamplerReceipt.milliseconds(budget))
        XCTAssertEqual(receipt.refusal, "deadline")
        XCTAssertFalse(acquisition.hasVerifiedOutputBinding)
        XCTAssertTrue(receipt.summary.contains("bindingEverAcquired=true"))
        XCTAssertFalse(receipt.summary.contains("/usr/bin/sample"))
    }

    func testSamplerReceiptBoundsObservationProgressAndRejectsRawRefusalText() {
        var receipt = DesktopReadinessFailureDiagnostic.SamplerReceipt()
        receipt.preloop(spawn: .seconds(100), metadata: .milliseconds(12), write: .milliseconds(20), sync: .milliseconds(8))
        receipt.file(bytes: 0, elapsed: .zero)
        receipt.file(bytes: 123, elapsed: .milliseconds(50))
        receipt.file(bytes: Int64.max, elapsed: .seconds(100))
        receipt.file(bytes: nil, elapsed: .seconds(101))
        for _ in 0 ..< 1100 {
            receipt.observe(.running, elapsed: .milliseconds(10))
        }
        receipt.observe(.interrupted, elapsed: .milliseconds(70))
        receipt.observe(.ownershipLost, elapsed: .seconds(100))
        receipt.iteration(.seconds(100), bound: false, elapsed: .seconds(100), reason: "/invented/private/tool-output")
        XCTAssertEqual(receipt.spawnMs, 60000)
        XCTAssertEqual(receipt.firstWaitMs, 10)
        XCTAssertEqual(receipt.running, 1024)
        XCTAssertEqual(receipt.interrupted, 1)
        XCTAssertEqual(receipt.lost, 1)
        XCTAssertEqual(receipt.maxGapMs, 59930)
        XCTAssertEqual(receipt.maxIterationMs, 60000)
        XCTAssertEqual(receipt.firstNonzeroMs, 50)
        XCTAssertEqual(receipt.maxBytes, DesktopReadinessFailureDiagnostic.maximumStackBytes + 1)
        XCTAssertEqual(receipt.lastBytes, -1)
        XCTAssertTrue(receipt.fileRefused)
        XCTAssertEqual(receipt.refusal, "other")
        XCTAssertFalse(receipt.summary.contains("private/tool-output"))
        XCTAssertLessThan(receipt.summary.utf8.count, 1024)
    }

    func testSamplerReceiptSeparatesAttemptedSignalsFromObservedJoinStatus() {
        var receipt = DesktopReadinessFailureDiagnostic.SamplerReceipt()
        receipt.signal(kill: false, elapsed: .seconds(5), result: -1, error: ESRCH)
        XCTAssertEqual(receipt.termOutcome, "missing")
        XCTAssertEqual(receipt.joinMs, -1)
        XCTAssertEqual(receipt.exit, "unobserved")
        receipt.signal(kill: true, elapsed: .seconds(6), result: 0, error: EPERM)
        receipt.observe(.joined, elapsed: .milliseconds(6020))
        receipt.didJoin(status: SIGKILL, elapsed: .milliseconds(6020))
        XCTAssertEqual(receipt.killOutcome, "sent")
        XCTAssertEqual(receipt.joined, 1)
        XCTAssertEqual(receipt.joinMs, 6020)
        XCTAssertEqual(receipt.exit, "kill")
        for (status, expected) in [(Int32(0), "exit0"), (Int32(3 << 8), "exitNonzero"), (SIGTERM, "term"), (SIGABRT, "other")] {
            var joined = DesktopReadinessFailureDiagnostic.SamplerReceipt()
            joined.didJoin(status: status, elapsed: .seconds(1))
            XCTAssertEqual(joined.exit, expected)
        }
    }

    func testSamplerFirstIdentityCanArriveWithinTheExistingBudget() {
        let parent = Int32(7)
        let identity = DesktopBackgroundProcessIdentity(pid: 42, parent: parent, startedSeconds: 1, startedMicroseconds: 2)
        var state = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: parent, firstIdentity: nil, firstImage: nil)
        state.observe(identity: nil, image: nil, ownedUnreaped: true, elapsed: .zero)
        XCTAssertEqual(state.phase, .awaitingIdentity)
        XCTAssertNil(state.binding)
        state.observe(identity: identity, image: "/invented/exec-transition", ownedUnreaped: true, elapsed: .seconds(1))
        XCTAssertEqual(state.phase, .awaitingIdentity)
        state.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: .seconds(2))
        XCTAssertEqual(state.phase, .verified)
        XCTAssertTrue(state.binding == identity)
        let facts = state.summary(elapsed: .seconds(2))
        XCTAssertTrue(facts.contains("firstRead=false"))
        XCTAssertTrue(facts.contains("currentImageMatch=true"))
        XCTAssertTrue(facts.contains("elapsedMs=2000"))
        XCTAssertFalse(facts.contains("/usr/bin/sample"))
    }

    func testSamplerAcquisitionRefusesUnprovedExitDeadlineAndPostBindingLoss() {
        let parent = Int32(7)
        let identity = DesktopBackgroundProcessIdentity(pid: 42, parent: parent, startedSeconds: 1, startedMicroseconds: 2)
        var pending = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: parent, firstIdentity: nil, firstImage: nil)
        XCTAssertNil(pending.binding) // Joining now cannot publish an unverified stack.
        pending.observe(identity: nil, image: nil, ownedUnreaped: true, elapsed: DesktopReadinessFailureDiagnostic.samplerDeadline)
        XCTAssertEqual(pending.phase, .refused)
        XCTAssertEqual(pending.refusal, "deadline")
        XCTAssertNil(pending.binding)
        var relationship = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: parent, firstIdentity: nil, firstImage: nil)
        relationship.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: false, elapsed: .zero)
        XCTAssertEqual(relationship.phase, .refused)
        XCTAssertNil(relationship.binding)
        let wrongParent = DesktopBackgroundProcessIdentity(pid: 42, parent: parent + 1, startedSeconds: 1, startedMicroseconds: 2)
        var foreign = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: parent, firstIdentity: nil, firstImage: nil)
        foreign.observe(identity: wrongParent, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: .zero)
        XCTAssertEqual(foreign.refusal, "sampler-parent-refused")
        let changed = DesktopBackgroundProcessIdentity(pid: 42, parent: parent, startedSeconds: 2, startedMicroseconds: 2)
        let losses: [(DesktopBackgroundProcessIdentity?, String)] = [
            (nil, "/usr/bin/sample"),
            (identity, "/invented/other"),
            (changed, "/usr/bin/sample"),
        ]
        for (current, image) in losses {
            var state = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(
                parent: parent,
                firstIdentity: identity,
                firstImage: "/usr/bin/sample"
            )
            state.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: .zero)
            XCTAssertEqual(state.phase, .verified)
            state.observe(identity: current, image: image, ownedUnreaped: true, elapsed: .seconds(1))
            XCTAssertEqual(state.refusal, "sampler-identity-refused")
            XCTAssertEqual(state.phase, .refused)
        }
    }

    func testSamplerMetadataLossReconcilesOnlyActualOwnedExit() {
        let identity = DesktopBackgroundProcessIdentity(pid: 42, parent: 7, startedSeconds: 1, startedMicroseconds: 2)
        func verified() -> DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition {
            var state = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: 7, firstIdentity: nil, firstImage: nil)
            state.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: .zero)
            return state
        }
        // Deterministic exit between the first WNOHANG=0 and public metadata reads.
        for (current, image) in [(identity, nil), (nil, "/usr/bin/sample")] as [(DesktopBackgroundProcessIdentity?, String?)] {
            var state = verified(), rechecks = 0
            let observation = state.observeRunning(identity: current, image: image, elapsed: .seconds(1)) {
                rechecks += 1
                return .joined
            }
            XCTAssertEqual(rechecks, 1)
            XCTAssertEqual(observation, .joined)
            XCTAssertEqual(state.phase, .verified)
            XCTAssertEqual(state.binding, identity)
            XCTAssertNil(state.refusal)
            var lifecycle = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
            XCTAssertEqual(lifecycle.advance(observation, elapsed: .seconds(1), refused: false), .joined)
            XCTAssertEqual(lifecycle.advance(.running, elapsed: .seconds(6), refused: true), .finished)
        }
        for exit in [DesktopReadinessFailureDiagnostic.SamplerLifecycle.Observation.running, .ownershipLost, .interrupted] {
            var state = verified()
            XCTAssertEqual(state.observeRunning(identity: nil, image: "/usr/bin/sample", elapsed: .seconds(1), observeExit: { exit }), exit)
            XCTAssertEqual(state.phase, .refused)
            var lifecycle = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
            let expected: DesktopReadinessFailureDiagnostic.SamplerLifecycle.Action = exit == .running ? .terminate :
                exit == .ownershipLost ? .unconfirmed : .wait
            XCTAssertEqual(lifecycle.advance(exit, elapsed: .seconds(1), refused: true), expected)
        }
        let changed = DesktopBackgroundProcessIdentity(pid: 42, parent: 7, startedSeconds: 2, startedMicroseconds: 2)
        for (current, image) in [(changed, nil), (nil, "/invented/other"), (
            identity,
            "/invented/other"
        )] as [(DesktopBackgroundProcessIdentity?, String?)] {
            var state = verified(), rechecks = 0
            _ = state.observeRunning(identity: current, image: image, elapsed: .seconds(1)) {
                rechecks += 1
                return .joined
            }
            XCTAssertEqual(rechecks, 0) // Actual changed metadata is never forgiven by an exit.
            XCTAssertEqual(state.refusal, "sampler-identity-refused")
        }
        var unverified = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: 7, firstIdentity: nil, firstImage: nil)
        var rechecks = 0
        _ = unverified.observeRunning(identity: nil, image: nil, elapsed: .seconds(1)) {
            rechecks += 1
            return .joined
        }
        XCTAssertEqual(rechecks, 0)
        XCTAssertNil(unverified.binding)
        XCTAssertEqual(unverified.phase, .awaitingIdentity)
    }

    func testSamplerBothMetadataAbsentWaitsOnlyForBoundedOwnedExit() {
        let identity = DesktopBackgroundProcessIdentity(pid: 42, parent: 7, startedSeconds: 1, startedMicroseconds: 2)
        func awaiting() -> DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition {
            var state = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: 7, firstIdentity: nil, firstImage: nil)
            state.observe(identity: identity, image: "/usr/bin/sample", ownedUnreaped: true, elapsed: .zero)
            for elapsed in [Duration.seconds(1), .seconds(2), .seconds(3)] {
                XCTAssertEqual(state.observeRunning(identity: nil, image: nil, elapsed: elapsed) {
                    XCTFail("Pending exit uses the ordinary owned wait loop, not extra rechecks")
                    return .joined
                }, .running)
                XCTAssertEqual(state.phase, .awaitingOwnedExit)
                XCTAssertFalse(state.hasVerifiedOutputBinding)
            }
            return state
        }
        var joined = awaiting()
        joined.observeJoined(status: 0, elapsed: .seconds(4))
        XCTAssertEqual(joined.phase, .joinedOwnedExit)
        XCTAssertTrue(joined.hasVerifiedOutputBinding)
        XCTAssertEqual(joined.binding, identity)
        XCTAssertTrue(joined.summary(elapsed: .seconds(4)).contains("awaitingExitObservations=3"))
        for (status, elapsed) in [(Int32(0), DesktopReadinessFailureDiagnostic.samplerDeadline), (1, .seconds(4)), (9, .seconds(4))] {
            var refused = awaiting()
            refused.observeJoined(status: status, elapsed: elapsed)
            XCTAssertEqual(refused.phase, .refused)
            XCTAssertFalse(refused.hasVerifiedOutputBinding)
            refused.observeJoined(status: 0, elapsed: .seconds(4))
            XCTAssertFalse(refused.hasVerifiedOutputBinding) // Earlier refusal cannot be erased.
        }
        var expired = awaiting()
        _ = expired.observeRunning(identity: nil, image: nil, elapsed: DesktopReadinessFailureDiagnostic.samplerDeadline) { .joined }
        XCTAssertEqual(expired.refusal, "deadline")
        XCTAssertFalse(expired.hasVerifiedOutputBinding)
        let changed = DesktopBackgroundProcessIdentity(pid: 42, parent: 8, startedSeconds: 2, startedMicroseconds: 2)
        for (current, image) in [(identity, "/usr/bin/sample"), (changed, nil), (
            nil,
            "/invented/other"
        )] as [(DesktopBackgroundProcessIdentity?, String?)] {
            var reappeared = awaiting()
            _ = reappeared.observeRunning(identity: current, image: image, elapsed: .seconds(4)) { .joined }
            XCTAssertEqual(reappeared.refusal, "sampler-identity-reappeared")
            reappeared.observeJoined(status: 0, elapsed: .seconds(4))
            XCTAssertFalse(reappeared.hasVerifiedOutputBinding)
        }
        var neverBound = DesktopReadinessFailureDiagnostic.SamplerIdentityAcquisition(parent: 7, firstIdentity: nil, firstImage: nil)
        neverBound.observeJoined(status: 0, elapsed: .seconds(1))
        XCTAssertFalse(neverBound.hasVerifiedOutputBinding)
        // Lost ownership/reaper permission terminates the outer production path;
        // neither condition is a physical join that can enable this pending output.
        let pending = awaiting()
        var lifecycle = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
        XCTAssertEqual(lifecycle.advance(.ownershipLost, elapsed: .seconds(4), refused: false), .unconfirmed)
        XCTAssertFalse(pending.hasVerifiedOutputBinding)
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.permitsSoleWaiter(defaultHandler: false, autoReaps: false))
        XCTAssertFalse(DesktopReadinessFailureDiagnostic.permitsSoleWaiter(defaultHandler: true, autoReaps: true))
    }

    func testSamplerLifecycleReapOrECHILDRevokesAllSignalAuthority() {
        var reaped = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
        XCTAssertEqual(reaped.advance(.joined, elapsed: .zero, refused: false), .joined)
        XCTAssertEqual(reaped.advance(.running, elapsed: .seconds(5), refused: true), .finished)
        var lost = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
        XCTAssertEqual(lost.advance(.ownershipLost, elapsed: .zero, refused: true), .unconfirmed)
        XCTAssertEqual(lost.advance(.running, elapsed: .seconds(6), refused: true), .finished)
        var interrupted = DesktopReadinessFailureDiagnostic.SamplerLifecycle()
        XCTAssertEqual(interrupted.advance(.interrupted, elapsed: .seconds(5), refused: true), .wait)
        XCTAssertEqual(
            interrupted.advance(.interrupted, elapsed: DesktopReadinessFailureDiagnostic.samplerAbandonment, refused: true),
            .unconfirmed
        )
    }

    @MainActor
    func testActualPinnedOwnedNodeSamplerPublishesOnlyJoinedBoundedPrivateStack() async throws {
        try makeRuntime(host: "process.stdout.write('ready');process.stdin.resume();")
        let process = Process(), output = Pipe(), input = Pipe(), capture = Capture()
        let node = try XCTUnwrap(fixtureNode)
        process.executableURL = node
        process.arguments = ["-e", "process.stdout.write('ready');process.stdin.once('end',()=>process.exit(0));process.stdin.resume();"]
        process.environment = [
            "PATH": "/usr/bin:/bin",
            "OMNESIS_RUNTIME_MODE": "test",
            "OMNESIS_TELEMETRY": "0",
            "OMNESIS_E2E_NATIVE_READINESS": "1",
        ]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try installCaptures([(output.fileHandleForReading, capture)])
        do { try process.run() }
        catch {
            // Preserve the exact reader and any observed-live launch for common teardown.
            if process.isRunning { processes.append(process) }
            throw error
        }
        processes.append(process)
        let owned = try? DesktopBackgroundProcessIdentity.read(process.processIdentifier)
        var failure: Error?
        do {
            guard let owned else { throw TestFailure.diagnostics("Sampler target identity unavailable") }
            let deadline = ContinuousClock.now.advanced(by: .seconds(5))
            while !capture.text.contains("ready"), process.isRunning, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            guard capture.text.contains("ready") else { throw TestFailure.diagnostics("Sampler target readiness absent") }
            let target = DesktopReadinessFailureDiagnostic.Target(identity: owned, node: node)
            var artifact: URL?
            let result = await DesktopReadinessFailureDiagnostic.sample(target) {
                artifact = $0
                self.armParentObservationAfterNodePublication()
            }
            // Fixed metadata only; the raw stack is never part of a failing assertion. The
            // receipt's timings stay in the log on success too, to track the tool's budget (#2385).
            print("Readiness sampler: \(result)")
            XCTAssertTrue(result.hasPrefix("result=collected,joined=true;"), result)
            XCTAssertTrue((try? DesktopBackgroundProcessIdentity.read(process.processIdentifier)) == owned)
            if let artifact {
                var info = stat()
                XCTAssertEqual(lstat(artifact.path, &info), 0)
                XCTAssertEqual(info.st_mode & 0o777, 0o600)
                XCTAssertEqual(info.st_nlink, 1)
                XCTAssertGreaterThan(info.st_size, 0)
                XCTAssertLessThanOrEqual(info.st_size, Int64(DesktopReadinessFailureDiagnostic.maximumStackBytes))
            } else { XCTFail("Joined sampler did not publish an artifact") }
        } catch { failure = error }
        // EOF controls only our own pipe; no synchronous main-actor wait on a live process.
        try? input.fileHandleForWriting.close()
        var deadline = ContinuousClock.now.advanced(by: .seconds(5))
        while process.isRunning, ContinuousClock.now < deadline {
            do { try await Task.sleep(for: .milliseconds(10)) } catch { usleep(10000) }
        }
        if process.isRunning, let owned, (try? DesktopBackgroundProcessIdentity.read(process.processIdentifier)) == owned {
            _ = Darwin.kill(process.processIdentifier, SIGKILL)
            deadline = .now.advanced(by: .seconds(5))
            while process.isRunning, ContinuousClock.now < deadline {
                do { try await Task.sleep(for: .milliseconds(10)) } catch { usleep(10000) }
            }
        }
        if process.isRunning {
            uncertainChildRegistration = true
            throw TestFailure.diagnostics("Owned sampler target cleanup unconfirmed")
        }
        if let failure { throw failure }
    }

    func testDiagnosticChildIsolationExcludesOwnedPipeIdentityAndPreservesExplicitNullStdio() async throws {
        try makeRuntime(host: "process.exit(0)")
        let node = try XCTUnwrap(fixtureNode)
        struct NodePin: Decodable { let executableSha256: String }
        let pin = try JSONDecoder().decode(
            NodePin.self,
            from: Data(contentsOf: node.deletingLastPathComponent().appendingPathComponent("node-fixture.json"))
        )
        guard try hash(Data(contentsOf: node)) == pin.executableSha256 else { throw TestFailure.fixture }
        let pipe = Pipe()
        var pid: pid_t = 0
        var spawned = false, didJoin = false
        var failure: Error?
        do {
            var identities: [[String: Any]] = []
            for handle in [pipe.fileHandleForReading, pipe.fileHandleForWriting] {
                let fd = handle.fileDescriptor
                let flags = fcntl(fd, F_GETFD)
                guard flags >= 0, fcntl(fd, F_SETFD, flags & ~FD_CLOEXEC) == 0,
                      fcntl(fd, F_GETFD) & FD_CLOEXEC == 0 else { throw TestFailure.fixture }
                var info = stat()
                guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFIFO else { throw TestFailure.fixture }
                identities.append([
                    "fd": fd,
                    "device": String(info.st_dev),
                    "inode": String(info.st_ino),
                    "type": String(info.st_mode & S_IFMT),
                ])
            }
            let identityJSON = try String(decoding: JSONSerialization.data(withJSONObject: identities), as: UTF8.self)
            let script = #"""
            const fs = require('node:fs');
            let passed = false;
            try {
              const original = JSON.parse(process.argv[1]);
              const excluded = original.every(entry => {
                try {
                  const state = fs.fstatSync(entry.fd, { bigint: true });
                  return !(String(BigInt.asIntN(32, state.dev)) === entry.device && String(state.ino) === entry.inode && String(state.mode & 61440n) === entry.type);
                } catch (error) { return error.code === 'EBADF'; }
              });
              const nullDevice = fs.statSync('/dev/null', { bigint: true });
              const explicitStdio = [0, 1, 2].every(fd => {
                const state = fs.fstatSync(fd, { bigint: true });
                return state.isCharacterDevice() && state.rdev === nullDevice.rdev;
              });
              passed = excluded && explicitStdio && fs.readSync(0, Buffer.alloc(1), 0, 1, null) === 0
                && fs.writeSync(1, 'owned-stdio-check') === 17 && fs.writeSync(2, 'owned-stdio-check') === 17;
            } catch {}
            process.exit(passed ? 0 : 9);
            """#
            var actions: posix_spawn_file_actions_t?
            guard posix_spawn_file_actions_init(&actions) == 0 else { throw TestFailure.fixture }
            defer { XCTAssertEqual(posix_spawn_file_actions_destroy(&actions), 0) }
            for fd in [STDIN_FILENO, STDOUT_FILENO, STDERR_FILENO] {
                guard posix_spawn_file_actions_addopen(&actions, fd, "/dev/null", fd == STDIN_FILENO ? O_RDONLY : O_WRONLY, 0) == 0 else {
                    throw TestFailure.fixture
                }
            }
            let arguments: [String] = [node.path, "-e", script, identityJSON]
            let environmentValues = ["PATH=/usr/bin:/bin"]
            let argv: [UnsafeMutablePointer<CChar>?] = arguments.map { strdup($0) } + [nil]
            let environment: [UnsafeMutablePointer<CChar>?] = environmentValues.map { strdup($0) } + [nil]
            defer { argv.forEach { free($0) }
                environment.forEach { free($0) }
            }
            guard argv.dropLast().allSatisfy({ $0 != nil }), environment.dropLast().allSatisfy({ $0 != nil }),
                  DesktopOwnedUISelfSampler.permitsSoleWaiter() else { throw TestFailure.fixture }
            // Existing pinned-Node functional initialization allowance, captured before launch.
            let startupDeadline = FixtureReadiness.bootstrapDeadline()
            let isolation = DesktopDiagnosticSpawnAttributes.withIsolation { attributes in
                argv.withUnsafeBufferPointer { args in environment.withUnsafeBufferPointer { env in
                    posix_spawn(&pid, node.path, &actions, attributes, args.baseAddress!, env.baseAddress!)
                } }
            }
            guard isolation.spawnStatus == 0 else { throw TestFailure.diagnostics("Diagnostic probe spawn or isolation refused") }
            spawned = true
            guard pid > 1 else { throw TestFailure.diagnostics("Diagnostic probe child identity unavailable") }
            var cleanupBegan: ContinuousClock.Instant?
            if isolation.refusal != nil {
                failure = TestFailure.diagnostics("Diagnostic probe attribute disposal unconfirmed")
                cleanupBegan = isolation.lifecycleAnchor
            }
            var lifecycle = DesktopOwnedUISelfSampler.SamplerLifecycle()
            var status: Int32 = 0
            while !didJoin {
                guard DesktopOwnedUISelfSampler.permitsSoleWaiter() else {
                    failure = failure ?? TestFailure.diagnostics("Diagnostic probe waiter policy changed")
                    break
                }
                if cleanupBegan == nil, Task.isCancelled || ContinuousClock.now >= startupDeadline {
                    if Task.isCancelled { failure = failure ?? CancellationError() }
                    else { failure = failure ?? TestFailure.diagnostics("Diagnostic probe initialization expired") }
                    cleanupBegan = .now
                }
                let waited = waitpid(pid, &status, WNOHANG)
                if waited == pid { didJoin = true
                    break
                }
                if waited < 0, errno != EINTR {
                    failure = failure ?? TestFailure.diagnostics("Diagnostic probe physical join unconfirmed")
                    break
                }
                if let cleanupBegan {
                    let observation: DesktopOwnedUISelfSampler.SamplerLifecycle.Observation = waited == 0 ? .running : .interrupted
                    switch lifecycle.advance(observation, elapsed: cleanupBegan.duration(to: .now), refused: true) {
                    case .terminate: _ = Darwin.kill(pid, SIGTERM)
                    case .kill: _ = Darwin.kill(pid, SIGKILL)
                    case .unconfirmed, .finished:
                        failure = failure ?? TestFailure.diagnostics("Diagnostic probe cleanup unconfirmed")
                    case .wait, .joined: break
                    }
                    if lifecycle.finished { break }
                }
                do { try await Task.sleep(for: .milliseconds(10)) }
                catch {
                    failure = failure ?? error
                    if cleanupBegan == nil { cleanupBegan = .now }
                    usleep(10000)
                }
            }
            if didJoin,
               status !=
               0 { failure = failure ?? TestFailure.diagnostics("Diagnostic probe did not verify pipe exclusion and explicit stdio") }
        } catch { failure = failure ?? error }
        if spawned, !didJoin {
            // Never close resources or adopt/signal the retained PID after losing the sole waiter.
            unconfirmedIsolationProbes.append((pid, pipe))
            uncertainChildRegistration = true
            throw failure ?? TestFailure.diagnostics("Diagnostic probe ownership retained after unconfirmed join")
        }
        var pipeRetired = true
        for handle in [pipe.fileHandleForReading, pipe.fileHandleForWriting] {
            do { try handle.close() } catch { failure = failure ?? error
                pipeRetired = false
            }
        }
        if !pipeRetired {
            unconfirmedIsolationProbes.append((pid, pipe))
            uncertainChildRegistration = true
        }
        if let failure { throw failure }
    }

    func testLiveDiagnosticBudgetSkipsIneligibleTargetsAndClaimsOnce() {
        var budget = DesktopReadinessFailureDiagnostic.LiveObservationBudget()
        XCTAssertFalse(budget.claim(eligible: false))
        XCTAssertFalse(budget.spent)
        XCTAssertFalse(budget.claim(eligible: false))
        XCTAssertTrue(budget.claim(eligible: true))
        XCTAssertTrue(budget.spent)
        XCTAssertFalse(budget.claim(eligible: true))
    }

    func testNativeRefusalDiagnosticsKeepOnlyFixedCodes() {
        let prefix = "The managed runtime lease could not be established: "
        XCTAssertEqual(DesktopReadinessFailureDiagnostic.nativeRefusalCode(prefix + "inUse\n"), "inUse")
        XCTAssertEqual(DesktopReadinessFailureDiagnostic.nativeRefusalCode(prefix + "private-fixture-secret\n"), "unknown")
        XCTAssertEqual(DesktopReadinessFailureDiagnostic.nativeRefusalCode("private-fixture-secret"), "none")
    }

    func testGuidedScrubRejectsOutOfOrderCommandWithoutReady() async throws {
        let script = scrubbedBackgroundModesScript(guided: true)
        try makeRuntime(host: script)
        let child = try start(["--data-use", encodedScope(), "--node", "-e", script], readinessStage: "shared-scrub")
        try await waitReady(child, marker: "scrub-initialized", until: child.bootstrapDeadline)
        try child.input.fileHandleForWriting.write(contentsOf: Data((scrubModes[1] + "\n").utf8))
        try await waitExited(child)
        XCTAssertEqual(child.process.terminationStatus, 1)
        XCTAssertFalse(child.capture.text.contains("ready"))
        XCTAssertFalse(child.diagnostics.text.contains("fixture-stage:scrub-before-"))
    }

    func testGuidedScrubEarlyEOFExitsWithoutReadyOrAnOperation() async throws {
        let script = scrubbedBackgroundModesScript(guided: true)
        try makeRuntime(host: script)
        let child = try start(["--data-use", encodedScope(), "--node", "-e", script], readinessStage: "shared-scrub")
        try await waitReady(child, marker: "scrub-initialized", until: child.bootstrapDeadline)
        try child.input.fileHandleForWriting.close()
        try await waitExited(child)
        XCTAssertEqual(child.process.terminationStatus, 1)
        XCTAssertFalse(child.capture.text.contains("ready"))
        XCTAssertFalse(child.diagnostics.text.contains("fixture-stage:scrub-before-"))
    }

    func testKilledGatewayDoesNotReleaseItsRawSdkDescendantsDataLease() async throws {
        try makeRuntime(host: "process.stdout.write('ready');process.stdin.resume();")
        let socket = home.appendingPathComponent("consumer.sock").path
        sockets.append(socket)
        let receipt = home.appendingPathComponent("consumer-child.json")
        let script = try CatalogFixtureChild.script(
            command: nil,
            arguments: ["--node", "-e", socketCommand(socket, catalogStages: true)],
            receipt: receipt,
            socket: socket
        )
        let gateway = try start(["--data-use", encodedScope(), "--node", "-e", script], readinessStage: "raw-descendant-controller")
        let child = try trackChild(gateway, receipt: receipt, socket: socket)
        try await waitReady(gateway, catalog: child, until: gateway.bootstrapDeadline)
        try retire()
        try child.killControllerAfterReady()
        try await waitExited(gateway)
        let denied = try start(exclusiveArguments())
        try await waitExited(denied)
        XCTAssertEqual(denied.process.terminationStatus, 78)
        XCTAssertTrue(denied.diagnostics.text.contains("inUse"), denied.diagnostics.text)
        try await child.cleanup { try self.sendExit(socket) }
        try await waitAbsent(socket)
        let available = try start(exclusiveArguments(), readinessStage: "raw-descendant-released")
        try await waitReady(available, until: available.bootstrapDeadline)
    }

    func testExclusiveDescriptorSurvivesOperationParentKillThroughWorkerMapping() async throws {
        let socket = home.appendingPathComponent("operation.sock").path
        sockets.append(socket)
        let args = try [
            "--data-inherit",
            "erase",
            XCTUnwrap(operationId),
            encodedScope(),
            "--node",
            "-e",
            socketCommand(socket, catalogStages: true),
        ]
        let receipt = home.appendingPathComponent("operation-child.json")
        let script = try CatalogFixtureChild.script(
            command: nil,
            arguments: args,
            receipt: receipt,
            socket: socket,
            inheritDataDescriptor: true
        )
        exclusivePhase(.exclusiveRuntimePrepareEnter)
        try makeRuntime(host: script)
        exclusivePhase(.exclusiveRuntimePrepareReturned)
        exclusivePhase(.exclusiveRetireEnter)
        try retire()
        exclusivePhase(.exclusiveRetireReturned)
        exclusivePhase(.exclusiveOperationStartEnter)
        let operation = try start(exclusiveArguments())
        exclusivePhase(.exclusiveOperationStartReturned)
        exclusivePhase(.exclusiveChildTrackEnter)
        let child = try trackChild(operation, receipt: receipt, socket: socket)
        exclusivePhase(.exclusiveChildTrackReturned)
        exclusivePhase(.exclusiveOperationReadyEnter)
        try await waitReady(operation, catalog: child, until: operation.bootstrapDeadline)
        exclusivePhase(.exclusiveOperationReadyReturned)
        exclusivePhase(.exclusiveControllerKillEnter)
        try child.killControllerAfterReady()
        exclusivePhase(.exclusiveControllerKillReturned)
        exclusivePhase(.exclusiveOperationExitEnter)
        try await waitExited(operation)
        exclusivePhase(.exclusiveOperationExitReturned)
        exclusivePhase(.exclusiveDeniedStartEnter)
        let denied = try start(exclusiveArguments())
        exclusivePhase(.exclusiveDeniedStartReturned)
        exclusivePhase(.exclusiveDeniedExitEnter)
        try await waitExited(denied)
        exclusivePhase(.exclusiveDeniedExitReturned)
        XCTAssertEqual(denied.process.terminationStatus, 78)
        XCTAssertTrue(denied.diagnostics.text.contains("inUse"), denied.diagnostics.text)
        exclusivePhase(.exclusiveChildCleanupEnter)
        try await child.cleanup(observe: exclusiveCleanupPhase) { try self.sendExit(socket) }
        exclusivePhase(.exclusiveChildCleanupReturned)
        exclusivePhase(.exclusiveSocketAbsentEnter)
        try await waitAbsent(socket)
        exclusivePhase(.exclusiveSocketAbsentReturned)
        try FileManager.default.removeItem(at: receipt)
        exclusivePhase(.exclusiveAvailableStartEnter)
        let available = try start(exclusiveArguments())
        exclusivePhase(.exclusiveAvailableStartReturned)
        let replacement = try trackChild(available, receipt: receipt, socket: socket)
        exclusivePhase(.exclusiveAvailableReadyEnter)
        try await waitReady(available, catalog: replacement, until: available.bootstrapDeadline)
        exclusivePhase(.exclusiveAvailableReadyReturned)
        XCTAssertNotEqual(try XCTUnwrap(replacement.identity), try XCTUnwrap(child.identity))
        try await replacement.cleanup(observe: exclusiveCleanupPhase) { try self.sendExit(socket) }
        XCTAssertFalse(available.process.isRunning)
        XCTAssertTrue(available.diagnostics.text.contains("fixture-stage:catalog-child-joined"))
    }

    private let scrubModes = [
        "--key-recovery",
        "--background-start",
        "--background-daemon",
        "--background-retire",
        "--verify-background-owner",
        "--verify-background-retirement",
        "--background-binding",
        "--background-rebind",
        "--background-nearby",
    ]

    func testSharedDataDescriptorCannotScrubEnvironmentAndEnterBackgroundControl() async throws {
        let script = scrubbedBackgroundModesScript(guided: true)
        try makeRuntime(host: script)
        let consumer = try start(["--data-use", encodedScope(), "--node", "-e", script], readinessStage: "shared-scrub")
        // Initial Node startup has its own allowance; then eight commanded native denials.
        // Each spawnSync retains its three-second bound, each observed phase five seconds.
        // Final ready is required within the eighth phase: maximum declared composition130s.
        try await waitReady(consumer, marker: "scrub-initialized", until: consumer.bootstrapDeadline)
        for (index, mode) in scrubModes.enumerated() {
            let phaseDeadline = ContinuousClock.now.advanced(by: .seconds(5))
            try consumer.input.fileHandleForWriting.write(contentsOf: Data((mode + "\n").utf8))
            try await waitReady(
                consumer, marker: "scrub-after-" + mode,
                requireFinalReady: index == scrubModes.count - 1, until: phaseDeadline
            )
        }
    }

    func testExclusiveDataDescriptorCannotScrubEnvironmentAndEnterBackgroundControl() async throws {
        exclusivePhase(.exclusiveScrubMethodEnter)
        defer { exclusivePhase(.exclusiveScrubMethodExit) }
        exclusivePhase(.exclusiveRuntimePrepareEnter)
        try makeRuntime(host: scrubbedBackgroundModesScript())
        exclusivePhase(.exclusiveRuntimePrepareReturned)
        exclusivePhase(.exclusiveRetireEnter)
        try retire()
        exclusivePhase(.exclusiveRetireReturned)
        exclusivePhase(.exclusiveOperationStartEnter)
        let operation = try start(exclusiveArguments())
        exclusivePhase(.exclusiveOperationStartReturned)
        exclusivePhase(.exclusiveScrubInitializedEnter)
        try await waitReady(operation, marker: "scrub-initialized", until: operation.bootstrapDeadline)
        exclusivePhase(.exclusiveScrubInitializedReturned)
        let performedBy = ContinuousClock.now.advanced(by: .seconds(5))
        exclusivePhase(.exclusiveScrubPerformWriteEnter)
        try operation.input.fileHandleForWriting.write(contentsOf: Data("perform\n".utf8))
        exclusivePhase(.exclusiveScrubPerformWriteReturned)
        exclusivePhase(.exclusiveOperationReadyEnter)
        try await waitReady(operation, until: performedBy)
        exclusivePhase(.exclusiveOperationReadyReturned)
    }

    func testExclusiveScrubInitializationRejectsEarlyEOF() async throws {
        try await refusedExclusiveScrubInstruction(nil)
    }

    func testExclusiveScrubInitializationRejectsInvalidInstruction() async throws {
        try await refusedExclusiveScrubInstruction("invalid\n")
    }

    private func refusedExclusiveScrubInstruction(_ instruction: String?) async throws {
        try makeRuntime(host: scrubbedBackgroundModesScript())
        try retire()
        let operation = try start(exclusiveArguments())
        try await waitReady(operation, marker: "scrub-initialized", until: operation.bootstrapDeadline)
        if let instruction { try operation.input.fileHandleForWriting.write(contentsOf: Data(instruction.utf8)) }
        else { try operation.input.fileHandleForWriting.close() }
        try await waitExited(operation)
        XCTAssertNotEqual(operation.process.terminationStatus, 0)
        XCTAssertFalse(operation.capture.text.contains("ready"))
        XCTAssertFalse(operation.diagnostics.text.contains("fixture-stage:scrub-before-"))
    }

    private func scrubbedBackgroundModesScript(guided: Bool = false) -> String {
        if guided {
            return """
            import {spawnSync} from 'node:child_process';
            import {fstatSync} from 'node:fs';
            const modes=\(literal(scrubModes));let index=0,pending='';
            function stage(name){process.stderr.write('fixture-stage:'+name+'\\n');}
            stage('scrub-enter');
            if (!fstatSync(7).isFile()) throw new Error('Owned DATA descriptor was not installed');
            process.stdin.setEncoding('utf8');
            process.stdin.on('data',chunk=>{try{
              pending+=chunk;if(pending.length>256)throw new Error('Invalid guided command');
              while(pending.includes('\\n')){
                const at=pending.indexOf('\\n'),mode=pending.slice(0,at);pending=pending.slice(at+1);
                if(index>=modes.length||mode!==modes[index])throw new Error('Out of order guided command');
                stage('scrub-before-'+mode);
                const child=spawnSync(process.execPath,[mode,'invalid'],{env:{},stdio:['ignore','pipe','pipe','ignore','ignore','ignore','ignore',7],timeout:3000});
                if(child.status!==78||!child.stderr.toString().includes('missingAuthority')||child.stdout.length!==0)throw new Error('DATA control boundary refusal missing');
                stage('scrub-after-'+mode);index++;
                if(index===modes.length){stage('scrub-complete');process.stdout.write('ready');}
              }
            }catch{stage('scrub-failed');process.exit(1)}});
            process.stdin.once('end',()=>process.exit(index===modes.length?0:1));
            stage('scrub-initialized');
            process.stdin.resume();
            """
        }
        return """
        import {spawnSync} from 'node:child_process';
        import {fstatSync} from 'node:fs';
        process.stderr.write('fixture-stage:scrub-enter\\n');
        if (!fstatSync(7).isFile()) throw new Error('Owned DATA descriptor was not installed');
        process.stdin.setEncoding('utf8');
        await new Promise((resolve,reject)=>{
          const end=()=>reject(new Error('Missing owned instruction'));
          process.stdin.once('end',end);
          process.stdin.once('data',chunk=>{process.stdin.removeListener('end',end);if(chunk!=='perform\\n')reject(new Error('Invalid owned instruction'));else resolve();});
          process.stderr.write('fixture-stage:scrub-initialized\\n');process.stdin.resume();
        });
        for (const mode of ['--key-recovery','--background-start','--background-daemon','--background-retire','--verify-background-owner','--verify-background-retirement','--background-binding','--background-rebind','--background-nearby']) {
          process.stderr.write('fixture-stage:scrub-before-'+mode+'\\n');
          const child=spawnSync(process.execPath,[mode,'invalid'],{env:{},stdio:['ignore','pipe','pipe','ignore','ignore','ignore','ignore',7],timeout:3000});
          if (child.status!==78 || !child.stderr.toString().includes('missingAuthority') || child.stdout.length!==0) throw new Error('DATA control boundary refusal missing');
          process.stderr.write('fixture-stage:scrub-after-'+mode+'\\n');
        }
        process.stderr.write('fixture-stage:scrub-complete\\n');
        process.stdout.write('ready');process.stdin.resume();
        """
    }

    func testMissingScopeAndLostExclusiveDescriptorRefuseBeforeExecutingNode() async throws {
        try makeRuntime(host: "process.stdout.write('ready');process.stdin.resume();")
        let missing = try start(["--node", "-e", "process.stdout.write('must-not-execute')"])
        try await waitExited(missing)
        XCTAssertEqual(missing.process.terminationStatus, 78)
        XCTAssertFalse(missing.capture.text.contains("must-not-execute"))
        try retire()
        let forged = try start([
            "--data-inherit",
            "erase",
            XCTUnwrap(operationId),
            encodedScope(),
            "--node",
            "-e",
            "process.stdout.write('must-not-execute')",
        ])
        try await waitExited(forged)
        XCTAssertEqual(forged.process.terminationStatus, 78)
        XCTAssertFalse(forged.capture.text.contains("must-not-execute"))
    }

    func testWrongRootAndStaleGenerationNeverGainExclusiveAuthority() throws {
        try retire()
        let path = URL(fileURLWithPath: scope.configDir + ".bootstrap").appendingPathComponent("retirement.json")
        var intent = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
        intent["root"] = ["device": "0", "inode": "0"]
        try write(intent, to: path)
        XCTAssertThrowsError(try DesktopDataUsageLease.acquire(
            scope: scope,
            epoch: String(repeating: "a", count: 64),
            purpose: .erase,
            operationId: operationId
        ))
        let stale = DesktopDataUsageLease.Scope(
            configDir: scope.configDir,
            instance: scope.instance,
            secretService: "dev.omnesis.desktop." + String(repeating: "b", count: 64)
        )
        XCTAssertThrowsError(try DesktopDataUsageLease.acquire(scope: stale, epoch: String(repeating: "a", count: 64)))
    }

    func testControllerDoesNotDeadlockItsOwnExclusiveErase() async throws {
        exclusivePhase(.exclusiveRuntimePrepareEnter)
        try makeRuntime(
            host: "process.stderr.write('fixture-stage:exclusive-host-enter\\n');process.stdout.write('ready',()=>process.stderr.write('fixture-stage:exclusive-ready-written\\n'));process.stdin.resume();"
        )
        exclusivePhase(.exclusiveRuntimePrepareReturned)
        exclusivePhase(.exclusiveControllerStartEnter)
        let controller = try start(
            ["--node", runtime.appendingPathComponent("packages/cli/dist/index.js").path, "desktop", "bridge"],
            readinessStage: "erase-controller"
        )
        exclusivePhase(.exclusiveControllerStartReturned)
        exclusivePhase(.exclusiveControllerReadyEnter)
        try await waitReady(controller, until: controller.bootstrapDeadline)
        exclusivePhase(.exclusiveControllerReadyReturned)
        exclusivePhase(.exclusiveRetireEnter)
        try retire()
        exclusivePhase(.exclusiveRetireReturned)
        exclusivePhase(.exclusiveOperationStartEnter)
        let operation = try start(exclusiveArguments(), readinessStage: "erase-exclusive")
        exclusivePhase(.exclusiveOperationStartReturned)
        exclusivePhase(.exclusiveOperationReadyEnter)
        try await waitReady(operation, until: operation.bootstrapDeadline)
        exclusivePhase(.exclusiveOperationReadyReturned)
        XCTAssertTrue(controller.process.isRunning)
    }

    func testRetiredMetadataChecksBindOnlyOwnedAccountsWithoutOpeningCorpus() throws {
        try retire()
        try FileManager.default.removeItem(atPath: scope.configDir)
        try DesktopDataUsageLease.validateKeychainMetadata(scope, account: "install-root-key-v1", service: scope.secretService)
        let legacy = scope.configDir + "/codex-home"
        try DesktopDataUsageLease.validateKeychainMetadata(
            scope,
            account: "cli|" + String(hash(Data(legacy.utf8)).prefix(16)),
            service: "Codex Auth"
        )
        XCTAssertThrowsError(try DesktopDataUsageLease.validateKeychainMetadata(
            scope,
            account: "cli|" + String(repeating: "0", count: 16),
            service: "Codex Auth"
        ))
        XCTAssertThrowsError(try DesktopDataUsageLease.acquire(scope: scope, epoch: String(repeating: "a", count: 64)))
    }

    func testRecoveryRootReadsUseExactScopedMarkerAccounts() throws {
        let suffix = Data(SHA256.hash(data: Data(scope.configDir.utf8))).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        for prefix in ["storage-encryption-state-v1:", "secret-files-state-v1:"] {
            XCTAssertTrue(DesktopDataUsageLease.isKeychainRead(scope, account: prefix + String(suffix.prefix(12))))
            XCTAssertFalse(DesktopDataUsageLease.isKeychainRead(scope, account: prefix + "wrong-scope"))
        }
        XCTAssertFalse(DesktopDataUsageLease.isKeychainRead(scope, account: "storage-encryption-state-v1"))
        try retire()
        let lease = try DesktopDataUsageLease.acquire(scope: scope, epoch: String(repeating: "a", count: 64), keychainRead: true)
        defer { withExtendedLifetime(lease) {} }
        XCTAssertThrowsError(try DesktopDataUsageLease.acquire(
            scope: scope, epoch: String(repeating: "a", count: 64), purpose: .erase, operationId: operationId
        ))
    }

    func testFutureGenerationMetadataRequiresCompletedEraseAndAbsentRoot() throws {
        try retire()
        let path = URL(fileURLWithPath: scope.configDir + ".bootstrap/retirement.json")
        let seed = UUID().uuidString.lowercased()
        var material = Data(scope.configDir.utf8)
        material.append(0)
        material.append(contentsOf: seed.utf8)
        let identity = hash(material), nextService = "dev.omnesis.desktop." + identity
        XCTAssertThrowsError(try DesktopDataUsageLease.validateKeychainMetadata(
            scope,
            account: "install-root-key-v1",
            service: nextService,
            proposedGeneration: seed
        ))
        var intent = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
        intent["phase"] = "complete"
        try write(intent, to: path)
        XCTAssertThrowsError(try DesktopDataUsageLease.validateKeychainMetadata(
            scope,
            account: "install-root-key-v1",
            service: nextService,
            proposedGeneration: seed
        ))
        try FileManager.default.removeItem(atPath: scope.configDir)
        try DesktopDataUsageLease.validateKeychainMetadata(
            scope,
            account: "install-root-key-v1",
            service: nextService,
            proposedGeneration: seed
        )
        let home = scope.configDir + "/codex-home/desktop-" + String(identity.prefix(16))
        try DesktopDataUsageLease.validateKeychainMetadata(
            scope,
            account: "cli|" + String(hash(Data(home.utf8)).prefix(16)),
            service: "Codex Auth",
            proposedGeneration: seed
        )
        XCTAssertThrowsError(try DesktopDataUsageLease.validateKeychainMetadata(
            scope,
            account: "install-root-key-v1",
            service: scope.secretService,
            proposedGeneration: seed
        ))
    }

    func testRestoreChildrenCanPrepareVerifyAndRollBackWithoutReadmittingTheHost() {
        for inherited in [false, true] {
            XCTAssertTrue(DesktopDataUsageLease.allowsRestore(phase: "stopping", inheriting: inherited))
            for phase in ["backed-up", "verifying", "rolling-back"] {
                XCTAssertEqual(DesktopDataUsageLease.allowsRestore(phase: phase, inheriting: inherited), inherited)
            }
            for phase in [
                "staged",
                "publishing",
                "published",
                "committed",
                "starting",
                "complete",
                "rolled-back",
                "recovery-required",
                "unknown",
            ] {
                XCTAssertFalse(DesktopDataUsageLease.allowsRestore(phase: phase, inheriting: inherited))
            }
        }
    }

    func testFailedRestoreStartCanRollBackButCannotRepublishAsNewRestore() throws {
        try retire()
        let parent = URL(fileURLWithPath: scope.configDir + ".bootstrap")
        let retirement = parent.appendingPathComponent("retirement.json")
        var intent = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: retirement)) as? [String: Any])
        intent["phase"] = "starting"
        try FileManager.default.removeItem(at: retirement)
        try write(intent, to: parent.appendingPathComponent("restore.json"))
        XCTAssertThrowsError(try DesktopDataUsageLease.acquire(
            scope: scope,
            epoch: String(repeating: "a", count: 64),
            purpose: .restore,
            operationId: operationId
        ))
        let lease = try DesktopDataUsageLease.acquire(
            scope: scope,
            epoch: String(repeating: "a", count: 64),
            purpose: .rollback,
            operationId: operationId
        )
        withExtendedLifetime(lease) {}
    }

    func testCatalogDiscoveryWitnessAndExclusiveLeaseRejectConcurrentWriters() throws {
        let cache = try catalogCache()
        let bytes = Data("{\"fixture\":true}".utf8)
        try bytes.write(to: cache)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: cache.path)
        let epoch = String(repeating: "a", count: 64), nonce = UUID().uuidString.lowercased()
        let data = try DesktopDataUsageLease.acquire(scope: scope, epoch: epoch)
        let catalog = try data.acquireCatalogDiscovery(nonce: nonce, epoch: epoch)
        let receipt = try catalogReceipt()
        XCTAssertEqual(receipt["nonce"] as? String, nonce)
        XCTAssertEqual(receipt["previousSha256"] as? String, hash(bytes))
        defer { withExtendedLifetime(catalog) {} }
        XCTAssertThrowsError(try data.acquireCatalogDiscovery(nonce: UUID().uuidString.lowercased(), epoch: epoch))
    }

    func testKilledDiscoveryControllerCannotReleaseSdkCatalogWriterOrDeleteItsWitness() async throws {
        try makeRuntime(host: "process.stdout.write('ready');process.stdin.resume();")
        _ = try catalogCache()
        let socket = home.appendingPathComponent("catalog.sock").path
        sockets.append(socket)
        let nonce = UUID().uuidString.lowercased()
        let args = try [
            "--catalog-discovery",
            nonce,
            "--data-use",
            encodedScope(),
            "--external",
            XCTUnwrap(fixtureNode).path,
            "-e",
            socketCommand(socket, catalogStages: true),
        ]
        let receipt = home.appendingPathComponent("catalog-child.json")
        let script = try CatalogFixtureChild.script(
            command: runtime.appendingPathComponent("runtime-exec").path,
            arguments: args, receipt: receipt, socket: socket
        )
        let controller = try start(["--data-use", encodedScope(), "--node", "-e", script], readinessStage: "catalog-controller")
        let child = try trackChild(controller, receipt: receipt, socket: socket, externalNode: fixtureNode)
        try await waitReady(controller, catalog: child, until: controller.bootstrapDeadline)
        let witness = try catalogReceipt()
        try child.killControllerAfterReady()
        try await waitExited(controller)
        let denied = try start([
            "--catalog-discovery",
            UUID().uuidString.lowercased(),
            "--data-use",
            encodedScope(),
            "--external",
            fixtureNode.path,
            "-e",
            "process.stdout.write('must-not-execute')",
        ])
        try await waitExited(denied)
        XCTAssertEqual(denied.process.terminationStatus, 78, denied.diagnostics.text)
        XCTAssertTrue(denied.diagnostics.text.contains("inUse"), denied.diagnostics.text)
        XCTAssertEqual(try catalogReceipt()["nonce"] as? String, witness["nonce"] as? String)
        XCTAssertFalse(denied.capture.text.contains("must-not-execute"))
        try sendExit(socket)
        try await waitAbsent(socket)
    }

    func testActualPinnedNativeSdkRetainsBothDataAndCatalogAuthority() async throws {
        try makeRuntime(host: "process.stdout.write('ready');process.stdin.resume();")
        let cache = try catalogCache()
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent(".codex-keychain-fixture", isDirectory: true)
        let metadata = try XCTUnwrap(JSONSerialization
            .jsonObject(with: Data(contentsOf: fixture.appendingPathComponent("codex-fixture.json"))) as? [String: Any])
        let qualifiedPolicy = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture.deletingLastPathComponent()
                .appendingPathComponent(".codex-backend-fixture/backend-fixture.json"))) as? [String: Any])
        guard qualifiedPolicy["owner"] as? String == "omnesis-desktop-codex-backend-test-fixture",
              let qualified = qualifiedPolicy["qualifiedRuntimeVersion"] as? String,
              metadata["owner"] as? String == "omnesis-desktop-codex-keychain-test-fixture",
              metadata["version"] as? String == qualified else { throw TestFailure.fixture }
        let binary = fixture.appendingPathComponent("codex"), handle = try FileHandle(forReadingFrom: binary)
        var digest = SHA256()
        while let bytes = try handle.read(upToCount: 1024 * 1024), !bytes.isEmpty {
            digest.update(data: bytes)
        }
        try handle.close()
        guard digest.finalize().map({ String(format: "%02x", $0) }).joined() == metadata["executableSha256"] as? String
        else { throw TestFailure.fixture }
        let policy = [
            "cli_auth_credentials_store=\"keyring\"", "features.shell_tool=false", "features.shell_snapshot=false",
            "features.hooks=false", "features.plugins=false", "mcp_servers={}", "notify=[]", "allow_login_shell=false",
            "project_doc_max_bytes=0", "history.persistence=\"none\"", "web_search=\"disabled\"", "features.memories=false",
            "analytics.enabled=false", "otel.log_user_prompt=false", "otel.log_agent_responses=false", "otel.log_sse_deltas=false",
            "otel.exporter=\"none\"", "otel.trace_exporter=\"none\"", "otel.metrics_exporter=\"none\"",
        ]
        let args = try [
            "--catalog-discovery",
            UUID().uuidString.lowercased(),
            "--data-use",
            encodedScope(),
            "--external",
            binary.path,
            "app-server",
            "--listen",
            "stdio://",
        ] + policy.flatMap { ["-c", $0] }
        let workspace = home.appendingPathComponent("sdk-workspace", isDirectory: true)
        try FileManager.default.createDirectory(at: workspace, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let sdk = try start(args, environment: [
            "HOME": home.path,
            "CODEX_HOME": cache.deletingLastPathComponent().path,
            "TMPDIR": home.path,
            "HTTP_PROXY": "http://127.0.0.1:9",
            "HTTPS_PROXY": "http://127.0.0.1:9",
            "RUST_LOG": "off",
        ], workingDirectory: workspace)
        try sdk.input.fileHandleForWriting
            .write(
                contentsOf: Data(
                    "{\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"omnesis-fixture\",\"version\":\"1\"},\"capabilities\":{\"experimentalApi\":true}}}\n"
                        .utf8
                )
            )
        let deadline = Date().addingTimeInterval(10)
        while !sdk.capture.text.contains("\"id\":1"), !sdk.capture.text.contains("\"id\": 1"), sdk.process.isRunning, Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(sdk.capture.text.contains("\"id\":1") || sdk.capture.text.contains("\"id\": 1"), sdk.diagnostics.text)
        let initialized = sdk.capture.text.split(separator: "\n").compactMap { line in
            (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
        }.first { $0["id"] as? Int == 1 }
        guard initialized?["result"] != nil, initialized?["error"] == nil else {
            throw TestFailure.diagnostics("SDK initialize failed: " + sdk.diagnostics.text + sdk.capture.text)
        }
        try sdk.input.fileHandleForWriting
            .write(
                contentsOf: Data(
                    "{\"method\":\"initialized\",\"params\":{}}\n{\"id\":2,\"method\":\"model/list\",\"params\":{\"limit\":1,\"includeHidden\":false}}\n"
                        .utf8
                )
            )
        let modelsDeadline = Date().addingTimeInterval(10)
        while !sdk.capture.text.contains("\"id\":2"), !sdk.capture.text.contains("\"id\": 2"), sdk.process.isRunning,
              Date() < modelsDeadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        let models = sdk.capture.text.split(separator: "\n").compactMap { line in
            (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
        }.first { $0["id"] as? Int == 2 }
        XCTAssertNotNil(models?["result"], sdk.diagnostics.text)
        XCTAssertNil(models?["error"])
        let competing = try start([
            "--catalog-discovery",
            UUID().uuidString.lowercased(),
            "--data-use",
            encodedScope(),
            "--external",
            fixtureNode.path,
            "-e",
            "process.stdout.write('must-not-execute')",
        ])
        try await waitExited(competing)
        XCTAssertEqual(competing.process.terminationStatus, 78, competing.diagnostics.text)
        XCTAssertTrue(competing.diagnostics.text.contains("inUse"), competing.diagnostics.text)
        try retire()
        let erase = try start(exclusiveArguments())
        try await waitExited(erase)
        XCTAssertEqual(erase.process.terminationStatus, 78, erase.diagnostics.text)
        XCTAssertTrue(erase.diagnostics.text.contains("inUse"), erase.diagnostics.text)
        try sdk.input.fileHandleForWriting.close()
        if sdk.process.isRunning { sdk.process.terminate() }
        try await waitExited(sdk)
        let available = try start(exclusiveArguments())
        try await waitReady(available, until: available.bootstrapDeadline)
    }

    func testLegacyIncarnationNeverObtainsDestructiveOrCatalogAuthority() throws {
        try FileManager.default.removeItem(atPath: scope.configDir + ".bootstrap/process-authority.json")
        try retire()
        XCTAssertThrowsError(try DesktopDataUsageLease.acquire(
            scope: scope,
            epoch: String(repeating: "a", count: 64),
            purpose: .erase,
            operationId: operationId
        )) { error in
            guard case DesktopDataUsageLease.Failure.legacyUnverified = error else { return XCTFail("Expected explicit legacy refusal") }
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: scope.configDir))
    }

    private func catalogCache() throws -> URL {
        let home = URL(fileURLWithPath: scope.configDir, isDirectory: true)
            .appendingPathComponent("codex-home", isDirectory: true)
            .appendingPathComponent(scope.instance, isDirectory: true)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return home.appendingPathComponent("models_cache.json")
    }

    private func catalogReceipt() throws -> [String: Any] {
        let path = URL(fileURLWithPath: scope.configDir + ".bootstrap", isDirectory: true)
            .appendingPathComponent(".catalog-" + String(scope.secretService.suffix(64)) + ".lock")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
    }

    private func makeRuntime(host: String) throws {
        let began = ContinuousClock.now
        defer { setupMilliseconds = Self.milliseconds(began.duration(to: .now)) }
        var build = Bundle(for: DataUsageLeaseTests.self).bundleURL.deletingLastPathComponent()
        var tool: URL?
        for _ in 0 ..< 5 {
            let candidate = build.appendingPathComponent("OmnesisRuntimeExec")
            if FileManager.default.isExecutableFile(atPath: candidate.path) { tool = candidate
                break
            }
            build.deleteLastPathComponent()
        }
        let input = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent(".node-fixture", isDirectory: true)
        let metadata = try JSONSerialization
            .jsonObject(with: Data(contentsOf: input.appendingPathComponent("node-fixture.json"))) as! [String: Any]
        let node = input.appendingPathComponent("node")
        fixtureNode = node
        XCTAssertEqual(try hash(Data(contentsOf: node)), metadata["executableSha256"] as? String)
        let cache = home.appendingPathComponent("runtime", isDirectory: true)
        let stage = home.appendingPathComponent("stage", isDirectory: true)
        try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for directory in ["packages/core/dist", "packages/cli/dist/desktop"] {
            try FileManager.default.createDirectory(at: stage.appendingPathComponent(directory), withIntermediateDirectories: true)
        }
        try FileManager.default.copyItem(at: XCTUnwrap(tool), to: stage.appendingPathComponent("runtime-exec"))
        try FileManager.default.copyItem(at: node, to: stage.appendingPathComponent("node"))
        let preload = "import{writeSync}from'node:fs';if(process.env.OMNESIS_TEST_READY_STAGES==='1')writeSync(2,'fixture-stage:preload-enter\\n');import{fileURLToPath}from'node:url';Object.defineProperty(process,'execPath',{value:fileURLToPath(new URL('../../../runtime-exec',import.meta.url)),writable:false,configurable:false});"
        try Data(preload.utf8).write(to: stage.appendingPathComponent("packages/core/dist/managed-runtime-bootstrap.js"))
        try Data(host.utf8).write(to: stage.appendingPathComponent("packages/cli/dist/desktop/data-operation.js"))
        try Data(
            "process.stderr.write('fixture-stage:controller-script-enter\\n');process.stdout.write('ready',()=>process.stderr.write('fixture-stage:controller-ready-written\\n'));process.stdin.resume();"
                .utf8
        )
        .write(to: stage.appendingPathComponent("packages/cli/dist/index.js"))
        let manifest: [String: Any] = [
            "format": 1,
            "codeUsageProtocol": 1,
            "dataUsageProtocol": 1,
            "processAuthorityProtocol": 3,
            "runtimeLauncher": "runtime-exec",
            "fixture": host,
            "inventory": [["path": "node", "executable": true], ["path": "runtime-exec", "executable": true]],
        ]
        let bytes = try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])
        try bytes.write(to: stage.appendingPathComponent("desktop-runtime.json"))
        runtime = cache.appendingPathComponent(hash(bytes), isDirectory: true)
        try FileManager.default.moveItem(at: stage, to: runtime)
    }

    private func retire() throws {
        var info = stat()
        guard lstat(scope.configDir, &info) == 0 else { throw TestFailure.fixture }
        try write(
            [
                "version": 1,
                "owner": "omnesis-desktop",
                "instance": scope.instance,
                "secretService": scope.secretService,
                "operationId": operationId!,
                "phase": "requested",
                "mode": "erase-data",
                "root": ["device": String(info.st_dev), "inode": String(info.st_ino)],
            ],
            to: URL(fileURLWithPath: scope.configDir + ".bootstrap").appendingPathComponent("retirement.json")
        )
    }

    private func encodedScope() throws -> String {
        try JSONEncoder().encode(scope!).base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private func exclusiveArguments() throws -> [String] {
        try ["--data-exclusive", "erase", operationId!, encodedScope()]
    }

    private func write(_ value: [String: Any], to path: URL) throws {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]).write(to: path)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path)
    }

    private func hash(_ value: Data) -> String {
        SHA256.hash(data: value).map { String(format: "%02x", $0) }.joined()
    }

    private func literal(_ value: some Encodable) -> String {
        String(data: try! JSONEncoder().encode(value), encoding: .utf8)!
    }

    private enum TestFailure: Error { case fixture
        case diagnostics(String)
    }

    private static func milliseconds(_ duration: Duration) -> Int {
        let value = Double(duration.components.seconds) * 1000 + Double(duration.components.attoseconds) / 1e15
        return Int(max(0, min(60000, value)))
    }

    private final class Capture: @unchecked Sendable {
        private let lock = NSLock()
        private var value = ""
        private var pending = ""
        private var eof = false
        private var stopped = false
        private var closed = false
        private var readFailure: Int32?
        private let began = ContinuousClock.now
        private var arrivals: [String: Int] = [:]
        private var uptimes: [String: Int] = [:]
        private let phases: Set<String> = [
            "preload-enter",
            "catalog-parent-enter",
            "catalog-child-spawned",
            "catalog-child-enter",
            "catalog-child-imported",
            "catalog-before-listen",
            "catalog-listening",
            "catalog-listen-error",
            "catalog-socket-observed",
            "catalog-ready-written",
            "catalog-child-joined",
        ]
        func prepare(_ reader: FileHandle) throws {
            let descriptor = reader.fileDescriptor
            let original = fcntl(descriptor, F_GETFL)
            guard original >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
            guard fcntl(descriptor, F_SETFL, original | O_NONBLOCK) == 0 else {
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
            let current = fcntl(descriptor, F_GETFL)
            guard current >= 0, current & O_NONBLOCK != 0,
                  current & ~O_NONBLOCK == original & ~O_NONBLOCK else {
                throw POSIXError(.EIO)
            }
        }

        private func readStatusLocked() -> String {
            guard let readFailure else { return "ok" }
            switch readFailure {
            case EBADF: return "bad-descriptor"
            case EIO: return "io-error"
            case EINVAL: return "invalid-read"
            default: return "other-read-error"
            }
        }

        var readStatus: String {
            lock.withLock { readStatusLocked() }
        }

        var hasReadFailure: Bool {
            lock.withLock { readFailure != nil }
        }

        func receive(_ reader: FileHandle) {
            // One gate covers actual file I/O and retirement: a queued callback cannot
            // read a closed handle, and close waits for an already-running read to finish.
            lock.lock()
            defer { lock.unlock() }
            guard !stopped, !eof, readFailure == nil else { return }
            var bytes = [UInt8](repeating: 0, count: 8192)
            let count = Darwin.read(reader.fileDescriptor, &bytes, bytes.count)
            if count < 0 {
                let code = errno
                if code == EAGAIN || code == EWOULDBLOCK || code == EINTR { return }
                readFailure = code
                reader.readabilityHandler = nil
                return
            }
            if count == 0 {
                reader.readabilityHandler = nil
                DataUsageLeaseTests.phase("reader-eof")
                eof = true
                return
            }
            appendLocked(Data(bytes.prefix(count)))
        }

        func close(_ reader: FileHandle) throws {
            reader.readabilityHandler = nil
            DataUsageLeaseTests.phase("reader-disarmed")
            lock.lock()
            defer { lock.unlock() }
            DataUsageLeaseTests.phase("reader-close-gate-entered")
            stopped = true
            if !closed {
                try reader.close()
                closed = true
            }
            guard readFailure == nil else {
                throw TestFailure.diagnostics("Owned capture failed: " + readStatusLocked())
            }
        }

        var reachedEOF: Bool {
            lock.withLock { eof }
        }

        var readerClosed: Bool {
            lock.withLock { closed }
        }

        var pendingCount: Int {
            lock.withLock { pending.count }
        }

        func append(_ data: Data) {
            guard !data.isEmpty else { return }
            lock.lock()
            defer { lock.unlock() }
            appendLocked(data)
        }

        private func appendLocked(_ data: Data) {
            let text = String(decoding: data, as: UTF8.self)
            value = String((value + text).suffix(8192))
            let lines = (pending + text).split(separator: "\n", omittingEmptySubsequences: false)
            pending = String((lines.last ?? "").suffix(4096))
            for line in lines.dropLast() {
                if line.hasPrefix("fixture-stage:") {
                    let phase = String(line.dropFirst("fixture-stage:".count))
                    if phases.contains(phase),
                       arrivals[phase] == nil { arrivals[phase] = DataUsageLeaseTests.milliseconds(began.duration(to: .now)) }
                } else if line.hasPrefix("fixture-uptime:") {
                    let parts = line.dropFirst("fixture-uptime:".count).split(separator: ":")
                    if parts.count == 2, phases.contains(String(parts[0])), let number = Int(parts[1]),
                       (0 ... 60000).contains(number) { uptimes[String(parts[0])] = number }
                }
            }
        }

        var timingSummary: String {
            lock.lock()
            defer { lock.unlock() }
            return arrivals.keys.sorted()
                .map { phase in "\(phase):emitted=\(uptimes[phase].map(String.init) ?? "unknown"),arrived=\(arrivals[phase]!)" }
                .joined(separator: "|")
        }

        var text: String {
            lock.lock()
            defer { lock.unlock() }
            return readFailure == nil ? value : ""
        }
    }

    private struct Running { let process: Process
        let capture: Capture
        let diagnostics: Capture
        let input: Pipe
        let output: Pipe
        let errors: Pipe
        let readinessStage: String
        let diagnosticTarget: DesktopReadinessFailureDiagnostic.Target?
        let setupMilliseconds: Int
        let spawnMilliseconds: Int
        let bootstrapDeadline: ContinuousClock.Instant
    }

    private func closeCapturedReadersAfterJoin() throws {
        guard !processes.contains(where: \.isRunning) else {
            throw TestFailure.diagnostics("Owned process is still running; readers retained")
        }
        // The caller has physically joined all catalog children and launched processes.
        // Capture's gate also joins any already-running file I/O before closing the reader.
        for (reader, capture) in capturedReaders {
            Self.phase("reader-close-enter")
            exclusivePhase(.exclusiveReaderCloseEnter)
            try capture.close(reader)
            exclusivePhase(.exclusiveReaderCloseReturned)
            Self.phase("reader-close-returned")
        }
        capturedReaders.removeAll()
    }

    private func installCaptures(_ readers: [(FileHandle, Capture)]) throws {
        // Retain the entire prelaunch cohort before any descriptor setup can fail.
        capturedReaders.append(contentsOf: readers)
        for (reader, capture) in readers {
            try capture.prepare(reader)
            reader.readabilityHandler = { capture.receive($0) }
        }
    }

    private func start(
        _ arguments: [String],
        environment: [String: String] = [:],
        workingDirectory: URL? = nil,
        readinessStage: String = "other"
    ) throws
        -> Running {
        let process = Process(), output = Pipe(), errors = Pipe(), input = Pipe()
        // A refused fixture child must produce diagnostics, never terminate the XCTest runner via SIGPIPE.
        guard fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else { throw TestFailure.fixture }
        let capture = Capture(), diagnostics = Capture()
        process.executableURL = runtime.appendingPathComponent("runtime-exec")
        process.arguments = arguments
        process.currentDirectoryURL = workingDirectory
        process.environment = ["PATH": "/usr/bin:/bin"].merging(environment) { _, value in value }
        if readinessStage != "other" { process.environment?["OMNESIS_TEST_READY_STAGES"] = "1" }
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        try installCaptures([(output.fileHandleForReading, capture), (errors.fileHandleForReading, diagnostics)])
        let spawning = ContinuousClock.now
        let bootstrapDeadline = FixtureReadiness.bootstrapDeadline()
        do { try process.run() }
        catch {
            // Readers were registered before launch, including the no-child error path.
            if process.isRunning { processes.append(process) }
            throw error
        }
        let spawnMilliseconds = Self.milliseconds(spawning.duration(to: .now))
        processes.append(process)
        return Running(
            process: process,
            capture: capture,
            diagnostics: diagnostics,
            input: input,
            output: output,
            errors: errors,
            readinessStage: readinessStage,
            diagnosticTarget: .init(process: process, runtime: runtime),
            setupMilliseconds: setupMilliseconds,
            spawnMilliseconds: spawnMilliseconds,
            bootstrapDeadline: bootstrapDeadline
        )
    }

    /// Failure-only metadata for this exact owned child; no path, PID, body or raw log is published.
    private func readinessDiagnostics(_ running: Running, catalog: CatalogFixtureChild? = nil) -> String {
        var executable = [CChar](repeating: 0, count: 4096)
        let inspected = proc_pidpath(running.process.processIdentifier, &executable, UInt32(executable.count)) > 0
        let image: String
        if inspected, let expected = running.process.executableURL {
            let actual = String(cString: executable)
            image = actual == expected.path ? "runtime-exec" :
                actual == expected.deletingLastPathComponent().appendingPathComponent("node").path ? "node" : "other"
        } else { image = "unavailable" }
        func pipeState(_ handle: FileHandle) -> String {
            var descriptor = pollfd(fd: handle.fileDescriptor, events: Int16(POLLIN), revents: 0)
            let result = Darwin.poll(&descriptor, 1, 0)
            return "poll=\(result),readable=\(descriptor.revents & Int16(POLLIN) != 0),hangup=\(descriptor.revents & Int16(POLLHUP) != 0),error=\(descriptor.revents & Int16(POLLERR) != 0)"
        }
        var allowed: Set = [
            "preload-enter", "controller-script-enter", "controller-ready-written", "exclusive-host-enter",
            "exclusive-ready-written", "scrub-enter", "scrub-initialized", "scrub-failed", "scrub-complete", "catalog-parent-enter",
            "catalog-child-spawned",
            "catalog-socket-observed", "catalog-ready-written", "catalog-child-enter", "catalog-before-listen",
            "catalog-child-imported", "catalog-listening", "catalog-listen-error", "catalog-child-joined", "catalog-child-error",
            "fork-parent-enter",
            "fork-child-spawned",
            "fork-child-enter", "fork-child-sent", "fork-parent-message", "fork-ready-written",
        ]
        for mode in [
            "key-recovery",
            "background-start",
            "background-daemon",
            "background-retire",
            "verify-background-owner",
            "verify-background-retirement",
            "background-binding",
            "background-rebind",
            "background-nearby",
        ] {
            allowed.insert("scrub-before---" + mode)
            allowed.insert("scrub-after---" + mode)
        }
        let stages = running.diagnostics.text.split(separator: "\n").compactMap { line -> String? in
            let prefix = "fixture-stage:"
            guard line.hasPrefix(prefix) else { return nil }
            let stage = String(line.dropFirst(prefix.count))
            return allowed.contains(stage) ? stage : nil
        }.suffix(24).joined(separator: ",")
        return "image=\(image); stdoutRead=\(running.capture.readStatus); stderrRead=\(running.diagnostics.readStatus); stdoutBytes=\(running.capture.text.utf8.count); stderrBytes=\(running.diagnostics.text.utf8.count); stdout[\(pipeState(running.output.fileHandleForReading))]; stderr[\(pipeState(running.errors.fileHandleForReading))]; stages=\(stages); setupMs=\(running.setupMilliseconds); spawnMs=\(running.spawnMilliseconds); stageTimingMs=\(running.diagnostics.timingSummary); childAdoptionAgeMs=\(catalog?.ageAtAdoptionMilliseconds.map(String.init) ?? "unknown"); childAgeMs=\(catalog?.ageMilliseconds().map(String.init) ?? "unknown"); nativeRefusal=\(running.diagnostics.text.contains("The managed runtime lease could not be established")); nativeCode=\(DesktopReadinessFailureDiagnostic.nativeRefusalCode(running.diagnostics.text))"
    }

    private func trackChild(_ running: Running, receipt: URL, socket: String, externalNode: URL? = nil) throws -> CatalogFixtureChild {
        do {
            let node = externalNode ?? runtime.appendingPathComponent("node")
            let child = try CatalogFixtureChild(
                parent: running.process, receipt: receipt,
                images: [runtime.appendingPathComponent("runtime-exec").path, node.path],
                node: node,
                joined: { running.diagnostics.text.contains("fixture-stage:catalog-child-joined") }
            )
            catalogChildren.append((child, socket))
            return child
        } catch {
            uncertainChildRegistration = true
            throw error
        }
    }

    private func waitReady(
        _ running: Running,
        catalog: CatalogFixtureChild? = nil,
        marker: String? = nil,
        requireFinalReady: Bool = false,
        until: ContinuousClock.Instant? = nil
    ) async throws {
        let observed: @Sendable () -> Bool = { [capture = running.capture, diagnostics = running.diagnostics] in
            guard !capture.hasReadFailure, !diagnostics.hasReadFailure else { return false }
            let reached = marker
                .map { expected in diagnostics.text.split(separator: "\n").contains(Substring("fixture-stage:" + expected)) } ?? capture
                .text.contains("ready")
            return reached && (!requireFinalReady || capture.text.contains("ready"))
        }
        let started = ContinuousClock.now
        try await FixtureReadiness.wait(
            until: until, isRunning: { running.process.isRunning },
            isReady: {
                if running.process.isRunning { try catalog?.tryAdopt() }
                return observed() && (catalog == nil || catalog?.identity != nil)
            }
        ) { _ in
            exclusivePhase(.exclusiveFailureDiagnosticEnter)
            let state = running.process.isRunning ? "running" :
                "exited status=\(running.process.terminationStatus) reason=\(running.process.terminationReason.rawValue)"
            let failure = "Ready marker absent; stage=\(running.readinessStage); controller \(state); elapsed=\(started.duration(to: .now)); expected=\(marker ?? "ready"); \(readinessDiagnostics(running, catalog: catalog))"
            let target: DesktopReadinessFailureDiagnostic.Target? = if let catalog, let identity = catalog.identity {
                .init(identity: identity, node: catalog.node)
            } else { running.diagnosticTarget }
            let observation = await DesktopReadinessFailureDiagnostic
                .collect(target: target) { observed() }
            exclusivePhase(.exclusiveFailureDiagnosticReturned)
            // The shared waiter latched failure before this diagnostic callback.
            throw TestFailure
                .diagnostics(failure + "; " + observation + "; postSample[" + readinessDiagnostics(running, catalog: catalog) + "]")
        }
    }

    private func waitExited(_ running: Running) async throws {
        let deadline = Date().addingTimeInterval(5)
        while running.process.isRunning, Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        guard !running.process.isRunning else { throw TestFailure.diagnostics(running.diagnostics.text) }
    }

    private func waitAbsent(_ path: String) async throws {
        let deadline = Date().addingTimeInterval(5)
        while FileManager.default.fileExists(atPath: path), Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        guard !FileManager.default.fileExists(atPath: path) else { throw TestFailure.fixture }
    }

    private func socketCommand(_ path: String, catalogStages: Bool = false) -> String {
        let imports = catalogStages ?
            "function stage(name){process.stderr.write('fixture-stage:'+name+'\\nfixture-uptime:'+name+':'+Math.min(60000,Math.floor(process.uptime()*1000))+'\\n');}stage('catalog-child-enter');const {default:net}=await import('node:net');const {default:fs}=await import('node:fs');stage('catalog-child-imported');" :
            "import net from'node:net';import fs from'node:fs';"
        let phases = catalogStages ?
            "s.once('listening',()=>stage('catalog-listening'));s.once('error',()=>{stage('catalog-listen-error');process.exit(1)});stage('catalog-before-listen');" :
            ""
        return "\(imports)let s=net.createServer(c=>c.once('data',()=>s.close(()=>{try{fs.unlinkSync(\(literal(path)))}catch{};process.exit(0)})));\(phases)s.listen(\(literal(path)));"
    }

    private func sendExit(_ path: String) throws {
        guard FileManager.default.fileExists(atPath: path) else { return }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw TestFailure.fixture }
        defer { Darwin.close(fd) }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8CString)
        guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { throw TestFailure.fixture }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes.map { UInt8(bitPattern: $0) }) }
        let connected = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard connected == 0 else { throw TestFailure.fixture }
        let byte: [UInt8] = [1]
        _ = byte.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, 1) }
    }
}
