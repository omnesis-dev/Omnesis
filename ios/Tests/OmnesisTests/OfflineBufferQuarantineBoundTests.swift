// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Nothing set aside is deleted to make room, so the quarantine needs other
/// bounds: a byte limit beside its count limit, past which a batch that runs
/// out of retries stays queued (where its source's share bounds it), and a
/// retention period after which set-aside batches go unasked.
final class OfflineBufferQuarantineBoundTests: XCTestCase {
    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-buffer-quarantine-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func config(
        maxBytes: Int = 1_000_000,
        retention: TimeInterval = 30 * 24 * 60 * 60,
        maxSourceShareBytes: Int? = nil
    )
        -> OfflineBuffer.Config {
        OfflineBuffer.Config(
            maxSizeBytes: 1_000_000,
            warningSizeBytes: 500_000,
            maxSourceShareBytes: maxSourceShareBytes,
            quarantineAfterAttempts: 1,
            quarantineGrace: 0,
            maxQuarantinedBatches: 25,
            maxQuarantinedBytes: maxBytes,
            quarantineRetention: retention
        )
    }

    private func makeBatch(sourceId: String = "apple-health:local", records: Int = 1) -> Batch {
        Batch(
            id: Batch.makeId(now: Date().addingTimeInterval(-8 * 60 * 60), sourceId: sourceId),
            sourceId: sourceId,
            tableName: "health_body",
            records: (0 ..< records).map { ["id": .string("r\($0)"), "value": .double(70)] },
            schema: nil,
            deletedIds: [],
            createdAt: Date()
        )
    }

    private func quarantinedFiles() throws -> [URL] {
        try FileManager.default.contentsOfDirectory(
            at: directory.appendingPathComponent("quarantine"), includingPropertiesForKeys: nil
        )
    }

    /// An empty quarantine takes one batch whatever its size, so an outsized
    /// batch can still be set aside and discarded; the next one that does
    /// not fit the byte limit stays queued.
    func testTheQuarantineIsBoundedByBytes() async throws {
        let buf = OfflineBuffer(directory: directory, config: config(maxBytes: 1000))
        let large = makeBatch(records: 40)
        let small = makeBatch()
        try await buf.enqueue(large)
        try await buf.enqueue(small)

        let first = try await buf.recordPermanentFailure(id: large.id)
        XCTAssertTrue(first, "An empty quarantine admits any batch")
        let second = try await buf.recordPermanentFailure(id: small.id)
        XCTAssertFalse(second, "Past the byte limit the batch stays queued")

        let queued = try await buf.listIds()
        XCTAssertEqual(queued, [small.id])
        let health = try await buf.healthSnapshot()
        XCTAssertEqual(health.quarantinedBatches, 1)
        XCTAssertEqual(health.heldUndeliverableBatches, 1)
        let kept = try quarantinedFiles().map(QueuedBatchFile.batchId(of:))
        XCTAssertEqual(kept, [large.id], "Nothing set aside was deleted to make room")
    }

    /// Batches held back in the queue keep counting toward their source's
    /// share, so a source the gateway keeps refusing stops queueing new
    /// pages while another source still has room.
    func testHeldBatchesCountTowardTheirSourcesShare() async throws {
        let buf = OfflineBuffer(directory: directory, config: config(maxBytes: 1, maxSourceShareBytes: 600))
        let refused = "core-location-visits:local"
        var queued = 0
        for _ in 0 ..< 10 {
            let batch = makeBatch(sourceId: refused)
            do {
                try await buf.enqueue(batch)
            } catch is OfflineBuffer.BufferFull {
                break
            }
            queued += 1
            _ = try await buf.recordPermanentFailure(id: batch.id)
        }
        let setAside = try await buf.quarantinedCount()
        XCTAssertEqual(setAside, 1, "Only the first fits the quarantine")
        let held = try await buf.count()
        XCTAssertEqual(held, queued - 1)
        XCTAssertGreaterThan(held, 0)
        do {
            try await buf.enqueue(makeBatch(sourceId: refused))
            XCTFail("The refused source's share is taken by what it holds")
        } catch is OfflineBuffer.BufferFull {}
        try await buf.enqueue(makeBatch(sourceId: "apple-health:local"))
    }

    /// Set-aside batches go once they have been set aside for the retention
    /// period, counted from when they were set aside, never from when the
    /// batch was made.
    func testSetAsideBatchesLeaveAfterTheRetentionPeriod() async throws {
        let retention: TimeInterval = 30 * 24 * 60 * 60
        let buf = OfflineBuffer(directory: directory, config: config(retention: retention))
        let expired = makeBatch()
        let recent = Batch(
            id: Batch.makeId(now: Date().addingTimeInterval(-90 * 24 * 60 * 60), sourceId: "apple-health:local"),
            sourceId: "apple-health:local",
            tableName: "health_body",
            records: [],
            schema: nil,
            deletedIds: [],
            createdAt: Date()
        )
        try await buf.enqueue(expired)
        try await buf.enqueue(recent)
        _ = try await buf.recordPermanentFailure(id: expired.id)
        _ = try await buf.recordPermanentFailure(id: recent.id)

        let both = try await buf.quarantinedCount()
        XCTAssertEqual(both, 2, "A batch made 90 days ago starts its retention when it is set aside")
        let file = try XCTUnwrap(quarantinedFiles().first { QueuedBatchFile.batchId(of: $0) == expired.id })
        try FileManager.default.setAttributes(
            [.modificationDate: Date().addingTimeInterval(-retention - 60)],
            ofItemAtPath: file.path
        )

        let health = try await buf.healthSnapshot()
        XCTAssertEqual(health.quarantinedBatches, 1)
        let kept = try quarantinedFiles().map(QueuedBatchFile.batchId(of:))
        XCTAssertEqual(kept, [recent.id])
    }
}
