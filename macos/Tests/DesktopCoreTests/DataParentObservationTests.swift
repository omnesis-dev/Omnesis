// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation
import XCTest

/// Pure selection/trigger policy and unarmed closure; no timer or sampler starts here.
final class DataParentObservationTests: XCTestCase {
    private let names = [
        "DataUsageLeaseTests.testActualPinnedOwnedNodeSamplerPublishesOnlyJoinedBoundedPrivateStack",
        "DesktopCoreTests.DataUsageLeaseTests.testActualPinnedOwnedNodeSamplerPublishesOnlyJoinedBoundedPrivateStack",
        "-[DesktopCoreTests.DataUsageLeaseTests testActualPinnedOwnedNodeSamplerPublishesOnlyJoinedBoundedPrivateStack]",
    ]

    func testOnlyExactPositiveControlNamesSelectTheParentWindow() {
        for name in names {
            XCTAssertEqual(DesktopOwnedUIObservation.dataParentSelection(name), .dataNodeCleanup)
            XCTAssertNil(DesktopOwnedUIObservation.dataParentSelection("prefix" + name))
            XCTAssertNil(DesktopOwnedUIObservation.dataParentSelection(name + "suffix"))
            XCTAssertNil(DesktopOwnedUIObservation.dataParentSelection(" " + name))
        }
        for name in [
            "",
            "testActualPinnedOwnedNodeSamplerPublishesOnlyJoinedBoundedPrivateStack",
            "OtherTests.testActualPinnedOwnedNodeSamplerPublishesOnlyJoinedBoundedPrivateStack",
            "DataUsageLeaseTests.testSharedDataDescriptorCannotScrubEnvironmentAndEnterBackgroundControl",
            "-[OtherModule.DataUsageLeaseTests testActualPinnedOwnedNodeSamplerPublishesOnlyJoinedBoundedPrivateStack]",
        ] {
            XCTAssertNil(DesktopOwnedUIObservation.dataParentSelection(name))
        }
    }

    func testParentWindowUsesTheExistingAbsoluteFiveSecondTrigger() {
        let began = ContinuousClock.now
        let trigger = DesktopOwnedUIObservation.Trigger(.dataNodeCleanup, began: began)
        XCTAssertEqual(trigger.deadline, began.advanced(by: .seconds(5)))
        XCTAssertFalse(trigger.isDue(at: began.advanced(by: .milliseconds(4999))))
        XCTAssertTrue(trigger.isDue(at: began.advanced(by: .seconds(5))))
        XCTAssertTrue(trigger.isDue(at: began.advanced(by: .seconds(6))))
        XCTAssertEqual(trigger.deadline, began.advanced(by: .seconds(5)))
    }

    func testUnarmedCloseRemainsConfirmedAndRefusesEveryLaterAdmission() async {
        let observation = DesktopOwnedUIObservation(.dataNodeCleanup)
        let initial = await observation.close()
        XCTAssertTrue(initial)
        let refused = observation.begin(.dataNodeCleanup)
        XCTAssertEqual(observation.begin(.dataNodeCleanup), refused)
        observation.end(refused)
        observation.record(.dataTeardown, .entered)
        let repeated = await observation.close()
        XCTAssertTrue(repeated)
        XCTAssertEqual(observation.begin(.dataNodeCleanup), refused)
    }

    func testNameProjectionKeepsOnlyTheFixedSelectedCase() throws {
        for name in names {
            let data = try JSONEncoder().encode(DesktopOwnedUIObservation.dataParentSelection(name))
            XCTAssertEqual(String(decoding: data, as: UTF8.self), "\"dataNodeCleanup\"")
            XCTAssertLessThanOrEqual(data.count, 32)
        }
        let secret = "invented-private-observation-name"
        for name in [secret, names[0] + secret, secret + names[0]] {
            let data = try JSONEncoder().encode(DesktopOwnedUIObservation.dataParentSelection(name))
            XCTAssertEqual(String(decoding: data, as: UTF8.self), "null")
            XCTAssertFalse(String(decoding: data, as: UTF8.self).contains(secret))
        }
    }

    func testReaderRetirementNeverSubstitutesForObserverJoin() {
        XCTAssertTrue(DesktopOwnedUIObservation.requiresFixtureRetention(readersRetired: false, observerJoined: false))
        XCTAssertTrue(DesktopOwnedUIObservation.requiresFixtureRetention(readersRetired: false, observerJoined: true))
        XCTAssertTrue(DesktopOwnedUIObservation.requiresFixtureRetention(readersRetired: true, observerJoined: false))
        XCTAssertFalse(DesktopOwnedUIObservation.requiresFixtureRetention(readersRetired: true, observerJoined: true))
    }

    func testChildIsolationVerifiesExactFlagsAndDisposesAttributesWithoutLaunchingAChild() throws {
        var calls = DesktopDiagnosticSpawnAttributes.Calls()
        var destructions = 0
        var destructionBegan: ContinuousClock.Instant?
        calls.destroy = { attributes in destructionBegan = .now
            destructions += 1
            return posix_spawnattr_destroy(attributes)
        }
        let result = DesktopDiagnosticSpawnAttributes.withIsolation(calls: calls) { attributes in
            var flags: Int16 = 0
            XCTAssertEqual(posix_spawnattr_getflags(attributes, &flags), 0)
            XCTAssertEqual(flags, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))
            return EAGAIN // Operation outcome only; no process is created in this policy test.
        }
        XCTAssertEqual(result.spawnStatus, EAGAIN)
        XCTAssertNil(result.refusal)
        XCTAssertTrue(result.destructionConfirmed)
        XCTAssertEqual(destructions, 1)
        XCTAssertLessThanOrEqual(
            result.lifecycleAnchor,
            try XCTUnwrap(destructionBegan),
            "Attribute disposal cannot renew a spawned child's budget"
        )
    }

    func testChildIsolationInitializationFailureNeverUsesOrDestroysAbsentAttributes() {
        var calls = DesktopDiagnosticSpawnAttributes.Calls()
        calls.initialize = { _ in EIO }
        calls.setFlags = { _, _ in XCTFail("Uninitialized attributes must not be used")
            return EIO
        }
        calls.getFlags = { _, _ in XCTFail("Uninitialized attributes must not be read")
            return EIO
        }
        calls.destroy = { _ in XCTFail("Absent attributes must not be destroyed")
            return EIO
        }
        let result = DesktopDiagnosticSpawnAttributes.withIsolation(calls: calls) { _ in
            XCTFail("Initialization failure must not admit a spawn")
            return 0
        }
        XCTAssertNil(result.spawnStatus)
        XCTAssertEqual(result.refusal, .initialize)
        XCTAssertTrue(result.destructionConfirmed)
    }

    func testChildIsolationSetReadAndMismatchFailuresDestroyAttributesWithoutSpawning() {
        for refused in [DesktopDiagnosticSpawnAttributes.Refusal.setFlags, .getFlags, .flagsMismatch] {
            var calls = DesktopDiagnosticSpawnAttributes.Calls()
            var destructions = 0
            calls.destroy = { attributes in destructions += 1
                return posix_spawnattr_destroy(attributes)
            }
            if refused == .setFlags { calls.setFlags = { _, _ in EIO } }
            else if refused == .getFlags { calls.getFlags = { _, _ in EIO } }
            else { calls.getFlags = { _, flags in flags.pointee = 0
                return 0
            } }
            let result = DesktopDiagnosticSpawnAttributes.withIsolation(calls: calls) { _ in
                XCTFail("Unverified descriptor policy must not admit a spawn")
                return 0
            }
            XCTAssertNil(result.spawnStatus)
            XCTAssertEqual(result.refusal, refused)
            XCTAssertTrue(result.destructionConfirmed)
            XCTAssertEqual(destructions, 1)
        }
    }

    func testAttributeDisposalRefusalPreservesSuccessfulSpawnOutcomeForExactChildDrain() {
        var calls = DesktopDiagnosticSpawnAttributes.Calls()
        calls.destroy = { attributes in
            XCTAssertEqual(posix_spawnattr_destroy(attributes), 0)
            return EIO // Retain failure semantics without leaking a native attribute object.
        }
        let result = DesktopDiagnosticSpawnAttributes.withIsolation(calls: calls) { _ in
            0 // No child: this tests only that cleanup failure cannot erase a spawn receipt.
        }
        XCTAssertEqual(result.spawnStatus, 0)
        XCTAssertEqual(result.refusal, .destroy)
        XCTAssertFalse(result.destructionConfirmed)

        calls.setFlags = { _, _ in EINVAL }
        let original = DesktopDiagnosticSpawnAttributes.withIsolation(calls: calls) { _ in
            XCTFail("Rejected isolation must not spawn")
            return 0
        }
        XCTAssertNil(original.spawnStatus)
        XCTAssertEqual(original.refusal, .setFlags, "A cleanup refusal must not replace the original construction error")
        XCTAssertFalse(original.destructionConfirmed)
    }

    func testSamplerProgressRecognizesOnlyFixedToolStagesAndNeverPublishesPrivateText() {
        let output = URL(fileURLWithPath: "/invented-private-location/stack.txt")
        let secret = "invented confidential tool output"
        let data = Data((
            "Sampling process 4242 for 1 second with 1 millisecond of run time between samples\n" +
                "Sampling completed, processing symbols...\r\n" +
                "Sample analysis of process 4242 written to file \(output.path)\n" + secret + "\n"
        ).utf8)
        let facts = DesktopReadinessFailureDiagnostic.SamplerProgress.parse(data, targetPID: 4242, output: output)
        XCTAssertEqual(facts.refusal, .none)
        XCTAssertEqual(facts.bytes, data.count)
        XCTAssertTrue(facts.samplingStarted)
        XCTAssertTrue(facts.samplingCompleted)
        XCTAssertTrue(facts.reportWritten)
        XCTAssertEqual(facts.unknownLines, 1)
        XCTAssertLessThanOrEqual(facts.summary.utf8.count, 384)
        for privateValue in [secret, output.path, "4242", "Sampling process"] {
            XCTAssertFalse(facts.summary.contains(privateValue))
        }
    }

    func testSamplerProgressDoesNotPromoteForeignIdentityMessagesOrPermissionGuesses() {
        let output = URL(fileURLWithPath: "/invented-output/stack.txt")
        let facts = DesktopReadinessFailureDiagnostic.SamplerProgress.parse(Data((
            "Sampling process 4343 for 1 second with 1 millisecond of run time between samples\n" +
                "Sample analysis of process 4242 written to file /other-private-output/stack.txt\n" +
                "invented permission denied context\n"
        ).utf8), targetPID: 4242, output: output)
        XCTAssertFalse(facts.samplingStarted)
        XCTAssertFalse(facts.samplingCompleted)
        XCTAssertFalse(facts.reportWritten)
        XCTAssertEqual(facts.unknownLines, 3)
        XCTAssertEqual(facts.refusal, .none, "Unrecognized tool text is not an inferred OS refusal")
        XCTAssertFalse(facts.summary.contains("permission"))
        let invalid = DesktopReadinessFailureDiagnostic.SamplerProgress.parse(Data([0xFF]), targetPID: 4242, output: output)
        XCTAssertEqual(invalid.refusal, .encoding)
    }

    func testSamplerProgressRequiresPhysicalJoinBeforeReadingOrDiscardingOwnFile() throws {
        try withProgressFile(Data("Sampling completed, processing symbols...\n".utf8)) { fd, path, original in
            let before = DesktopReadinessFailureDiagnostic.samplerProgress(
                fd, path: path, original: original, physicallyJoined: false, targetPID: 4242, output: path
            )
            XCTAssertEqual(before.refusal, .unjoined)
            XCTAssertEqual(before.bytes, 0)
            XCTAssertFalse(before.samplingCompleted)
            var untouched = stat()
            XCTAssertEqual(fstat(fd, &untouched), 0)
            XCTAssertEqual(untouched.st_size, original.st_size)
            var refusedCleanup = DesktopReadinessFailureDiagnostic.SamplerProgress()
            DesktopReadinessFailureDiagnostic.retireSamplerTemporaryFiles(
                progressFD: fd, progressURL: path, progressOriginal: original,
                directory: path.deletingLastPathComponent(), discardStack: true,
                physicallyJoined: false, progress: &refusedCleanup
            )
            XCTAssertTrue(refusedCleanup.cleanupRefused)
            XCTAssertFalse(refusedCleanup.removed)
            XCTAssertEqual(fstat(fd, &untouched), 0)
            XCTAssertEqual(untouched.st_size, original.st_size)
            let after = DesktopReadinessFailureDiagnostic.samplerProgress(
                fd, path: path, original: original, physicallyJoined: true, targetPID: 4242, output: path
            )
            XCTAssertEqual(after.refusal, .none)
            XCTAssertTrue(after.samplingCompleted)
            XCTAssertFalse(after.removed, "A snapshot is not a file retirement receipt")
        }
    }

    func testOversizeSamplerProgressIsRefusedAndOnlyJoinedOriginalInodeIsDiscarded() throws {
        let payload = Data(repeating: 120, count: DesktopReadinessFailureDiagnostic.SamplerProgress.maximumBytes + 1)
        try withProgressFile(payload) { fd, path, original in
            let unjoined = DesktopReadinessFailureDiagnostic.samplerProgress(
                fd, path: path, original: original, physicallyJoined: false, targetPID: 4242, output: path
            )
            XCTAssertEqual(unjoined.refusal, .unjoined)
            var info = stat()
            XCTAssertEqual(fstat(fd, &info), 0)
            XCTAssertEqual(info.st_size, Int64(payload.count))
            let joined = DesktopReadinessFailureDiagnostic.samplerProgress(
                fd, path: path, original: original, physicallyJoined: true, targetPID: 4242, output: path
            )
            XCTAssertEqual(joined.refusal, .oversize)
            XCTAssertEqual(joined.bytes, payload.count)
            XCTAssertTrue(joined.oversizeDiscarded)
            XCTAssertEqual(fstat(fd, &info), 0)
            XCTAssertEqual(info.st_size, 0)
            XCTAssertEqual(info.st_ino, original.st_ino)
            XCTAssertEqual(info.st_mode & 0o7777, 0o600)
        }
        try withProgressFile(Data(
            repeating: 120,
            count: DesktopReadinessFailureDiagnostic.SamplerProgress.maximumBytes
        )) { fd, path, original in
            let boundary = DesktopReadinessFailureDiagnostic.samplerProgress(
                fd, path: path, original: original, physicallyJoined: true, targetPID: 4242, output: path
            )
            XCTAssertEqual(boundary.refusal, .none)
            XCTAssertEqual(boundary.bytes, DesktopReadinessFailureDiagnostic.SamplerProgress.maximumBytes)
            XCTAssertFalse(boundary.oversizeDiscarded)
            var retained = stat()
            XCTAssertEqual(fstat(fd, &retained), 0)
            XCTAssertEqual(retained.st_size, Int64(DesktopReadinessFailureDiagnostic.SamplerProgress.maximumBytes))
        }
    }

    func testSamplerProgressRefusesReplacementSymlinkHardlinkAndPublicModeWithoutTouchingThem() throws {
        for change in ["replacement", "symlink", "hardlink", "public-mode"] {
            try withProgressFile(Data("original private progress".utf8)) { fd, path, original in
                let alternate = path.deletingLastPathComponent().appendingPathComponent("alternate")
                let sentinel = Data("fictional untouched sentinel".utf8)
                if change == "hardlink" {
                    XCTAssertEqual(Darwin.link(path.path, alternate.path), 0)
                } else if change == "public-mode" {
                    XCTAssertEqual(fchmod(fd, 0o644), 0)
                } else {
                    try sentinel.write(to: alternate)
                    try FileManager.default.removeItem(at: path)
                    if change == "symlink" { try FileManager.default.createSymbolicLink(at: path, withDestinationURL: alternate) }
                    else { try sentinel.write(to: path) }
                }
                let result = DesktopReadinessFailureDiagnostic.samplerProgress(
                    fd, path: path, original: original, physicallyJoined: true, targetPID: 4242, output: path
                )
                XCTAssertEqual(result.refusal, .file)
                XCTAssertFalse(result.removed)
                XCTAssertFalse(result.oversizeDiscarded)
                if change == "replacement" || change == "symlink" {
                    XCTAssertEqual(try Data(contentsOf: alternate), sentinel)
                    XCTAssertEqual(try Data(contentsOf: path), sentinel)
                }
            }
        }
    }

    func testSamplerProgressRejectsAnActualMutationAfterBoundedRead() throws {
        try withProgressFile(Data("Sampling completed, processing symbols...\n".utf8)) { fd, path, original in
            let result = DesktopReadinessFailureDiagnostic.samplerProgress(
                fd, path: path, original: original, physicallyJoined: true, targetPID: 4242, output: path,
                afterRead: { XCTAssertEqual(ftruncate(fd, 0), 0) }
            )
            XCTAssertEqual(result.refusal, .changed)
            XCTAssertFalse(result.samplingCompleted, "A changed snapshot cannot publish parsed progress")
            XCTAssertFalse(result.removed)
        }
    }

    func testBothSamplerCleanupPathsRetireTheNewProgressLeafWithoutRecursiveRemoval() throws {
        for discardStack in [false, true] {
            try withProgressFile(Data("private progress".utf8)) { fd, path, original in
                let directory = path.deletingLastPathComponent()
                try Data("fixed owner receipt".utf8).write(to: directory.appendingPathComponent("sampler-owner.json"))
                if discardStack { try Data("oversize stack fixture".utf8).write(to: directory.appendingPathComponent("stack.txt")) }
                var progress = DesktopReadinessFailureDiagnostic.SamplerProgress()
                DesktopReadinessFailureDiagnostic.retireSamplerTemporaryFiles(
                    progressFD: fd, progressURL: path, progressOriginal: original, directory: directory,
                    discardStack: discardStack, physicallyJoined: true, progress: &progress
                )
                XCTAssertTrue(progress.removed)
                XCTAssertTrue(progress.directoryRemoved)
                XCTAssertFalse(progress.cleanupRefused)
                XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
            }
        }
    }

    func testOversizeStackCleanupRetainsUnknownProgressOrExtraLeafWithoutThrowingOverPrimaryRefusal() throws {
        for foreignProgress in [false, true] {
            try withProgressFile(Data("private progress".utf8)) { fd, path, original in
                let directory = path.deletingLastPathComponent()
                try Data("fixed owner receipt".utf8).write(to: directory.appendingPathComponent("sampler-owner.json"))
                try Data("oversize stack fixture".utf8).write(to: directory.appendingPathComponent("stack.txt"))
                let sentinel = Data("fictional retained evidence".utf8)
                let unknown: URL
                if foreignProgress {
                    try FileManager.default.removeItem(at: path)
                    unknown = path
                } else { unknown = directory.appendingPathComponent("unexpected-owned-evidence") }
                try sentinel.write(to: unknown)
                var progress = DesktopReadinessFailureDiagnostic.SamplerProgress()
                DesktopReadinessFailureDiagnostic.retireSamplerTemporaryFiles(
                    progressFD: fd, progressURL: path, progressOriginal: original, directory: directory,
                    discardStack: true, physicallyJoined: true, progress: &progress
                )
                XCTAssertTrue(progress.cleanupRefused)
                XCTAssertFalse(progress.directoryRemoved)
                XCTAssertEqual(progress.removed, !foreignProgress)
                XCTAssertEqual(try Data(contentsOf: unknown), sentinel)
                XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("stack.txt").path))
                XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("sampler-owner.json").path))
            }
        }
    }

    private func withProgressFile(
        _ data: Data, body: (Int32, URL, stat) throws -> Void
    ) throws {
        let manager = FileManager.default
        let allocated = manager.temporaryDirectory.appendingPathComponent("omnesis-sampler-progress-" + UUID().uuidString)
        try manager.createDirectory(at: allocated, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let directory = allocated.resolvingSymlinksInPath()
        defer { try? manager.removeItem(at: directory) }
        let path = directory.appendingPathComponent("progress.txt")
        let fd = Darwin.open(path.path, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw POSIXError(.EIO) }
        defer { Darwin.close(fd) }
        let written = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
        guard written == data.count else { throw POSIXError(.EIO) }
        var original = stat()
        guard fstat(fd, &original) == 0 else { throw POSIXError(.EIO) }
        try body(fd, path, original)
    }
}
