// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// The offline buffer delivers a source's batches in the order they were
/// queued. That order is kept on disk in the file names, so it survives a
/// relaunch and never depends on the clock; batches queued by builds that
/// named files by id alone keep their place ahead of everything since.
final class OfflineBufferOrderTests: XCTestCase {
    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-buffer-order-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func makeBatch(id: String, sourceId: String = "apple-health:local", record: String = "r") -> Batch {
        Batch(
            id: id,
            sourceId: sourceId,
            tableName: "health_body",
            records: [["id": .string(record), "value": .double(70)]],
            schema: nil,
            deletedIds: [],
            createdAt: Date()
        )
    }

    /// Writes a batch the way a build without sequences queued it.
    private func writeLegacy(_ batch: Batch) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        try encoder.encode(batch).write(to: directory.appendingPathComponent("\(batch.id).json"))
    }

    func testOrderSurvivesARelaunchAndAClockStepBack() async throws {
        let made = Date(timeIntervalSince1970: 1_800_000_000)
        let first = makeBatch(id: Batch.makeId(now: made))
        try await OfflineBuffer(directory: directory).enqueue(first)

        let relaunched = OfflineBuffer(directory: directory)
        let second = makeBatch(id: Batch.makeId(now: made.addingTimeInterval(-60)))
        try await relaunched.enqueue(second)
        let third = makeBatch(id: Batch.makeId(now: made.addingTimeInterval(-30)))
        try await relaunched.enqueue(third)

        let queued = try await relaunched.listIds()
        XCTAssertEqual(queued, [first.id, second.id, third.id])
        let again = try await OfflineBuffer(directory: directory).listIds()
        XCTAssertEqual(again, [first.id, second.id, third.id], "Read back the same after another relaunch")
    }

    /// Ids made within one millisecond differ only in a random suffix, so
    /// sorting by id would deliver them in any order.
    func testBatchesMadeInOneMillisecondKeepTheirOrder() async throws {
        let buf = OfflineBuffer(directory: directory)
        let instant = Date(timeIntervalSince1970: 1_800_000_000)
        var ids: [String] = []
        for _ in 0 ..< 20 {
            let batch = makeBatch(id: Batch.makeId(now: instant, sourceId: "apple-health:local"))
            ids.append(batch.id)
            try await buf.enqueue(batch)
        }
        let queued = try await buf.listIds()
        XCTAssertEqual(queued, ids)
        let reread = try await OfflineBuffer(directory: directory).listIds()
        XCTAssertEqual(reread, ids)
    }

    /// The next sequence is one more than the highest still queued, so a
    /// batch queued after the head was delivered and the app relaunched
    /// still goes last.
    func testTheSequenceContinuesAcrossDeliveriesAndRelaunches() async throws {
        let first = OfflineBuffer(directory: directory)
        let head = makeBatch(id: Batch.makeId())
        let next = makeBatch(id: Batch.makeId())
        try await first.enqueue(head)
        try await first.enqueue(next)
        try await first.remove(id: head.id)

        let second = OfflineBuffer(directory: directory)
        let later = makeBatch(id: Batch.makeId(now: Date(timeIntervalSince1970: 1_000_000_000)))
        try await second.enqueue(later)
        let queued = try await OfflineBuffer(directory: directory).listIds()
        XCTAssertEqual(queued, [next.id, later.id])
    }

    /// A batch queued again under its own id replaces its file and keeps
    /// its place, rather than being counted twice.
    func testQueueingAQueuedIdAgainKeepsItsPlace() async throws {
        let buf = OfflineBuffer(directory: directory)
        let head = makeBatch(id: Batch.makeId(), record: "first")
        let next = makeBatch(id: Batch.makeId())
        try await buf.enqueue(head)
        try await buf.enqueue(next)
        try await buf.enqueue(makeBatch(id: head.id, record: "again"))

        let queued = try await buf.listIds()
        XCTAssertEqual(queued, [head.id, next.id])
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        XCTAssertEqual(files.count, 2)
        let replaced = try await buf.load(id: head.id)
        XCTAssertEqual(replaced?.records.first?["id"], .string("again"))
        let total = try await buf.totalSizeBytes()
        let onDisk = try files.reduce(0) { try $0 + XCTUnwrap($1.resourceValues(forKeys: [.fileSizeKey]).fileSize) }
        XCTAssertEqual(total, onDisk)
    }

    /// An app update finds batches queued by the previous build under
    /// `<id>.json`. They keep their order, go ahead of every batch queued
    /// since, count toward their source's share, keep their failure history,
    /// and are delivered exactly once each.
    func testAnUpdateDeliversTheOldBuildsBatchesFirstAndExactlyOnce() async throws {
        let base = Date(timeIntervalSince1970: 1_800_000_000)
        let legacy = (0 ..< 3).map { index in
            makeBatch(
                id: Batch.makeId(now: base.addingTimeInterval(Double(index)), sourceId: "apple-health:local"),
                record: "legacy-\(index)"
            )
        }
        for batch in legacy.reversed() {
            try writeLegacy(batch)
        }
        // The old build's failure history for its head batch.
        let run = "{\"\(legacy[0].id)\":{\"attempts\":1,\"firstAt\":0}}"
        try Data(run.utf8).write(to: directory.appendingPathComponent("delivery-attempts.state"))

        let buf = OfflineBuffer(directory: directory)
        let share = try await buf.queuedBytes(forSourceId: "apple-health:local")
        XCTAssertGreaterThan(share, 0, "The old build's batches count toward their source's share")
        // Made by a clock that reads earlier than every queued batch.
        let fresh = makeBatch(
            id: Batch.makeId(now: base.addingTimeInterval(-3600), sourceId: "apple-health:local"),
            record: "fresh"
        )
        try await buf.enqueue(fresh)
        let queued = try await buf.listIds()
        XCTAssertEqual(queued, legacy.map(\.id) + [fresh.id])

        let session = CollectorCoreTests.MockSession()
        session.responder = { req in
            let http = HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!
            return (Data("{}".utf8), http)
        }
        let gateway = try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "http://gateway.invalid:7600")),
            token: "omn_test",
            session: session
        )
        let stats = try await Uploader(gateway: gateway, buffer: buf).drain()

        XCTAssertEqual(stats.uploaded, 4)
        let sent = try session.calls.map { call -> String in
            let body = try XCTUnwrap(call.body)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
            let records = try XCTUnwrap(json["records"] as? [[String: Any]])
            return try XCTUnwrap(records.first?["id"] as? String)
        }
        XCTAssertEqual(sent, ["legacy-0", "legacy-1", "legacy-2", "fresh"])
        let left = try await buf.count()
        XCTAssertEqual(left, 0)
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        XCTAssertTrue(files.isEmpty, "Every delivered file is gone")
        let again = try await OfflineBuffer(directory: directory).count()
        XCTAssertEqual(again, 0, "Nothing comes back after a relaunch")
    }

    /// A queued batch's failure history, recorded by the old build, still
    /// counts once the update reads the batch back.
    func testAnOldBuildsFailureHistoryStillCounts() async throws {
        let batch = makeBatch(id: Batch.makeId(now: Date().addingTimeInterval(-8 * 60 * 60)))
        try writeLegacy(batch)
        let run = "{\"\(batch.id)\":{\"attempts\":1,\"firstAt\":0}}"
        try Data(run.utf8).write(to: directory.appendingPathComponent("delivery-attempts.state"))
        let config = OfflineBuffer.Config(
            maxSizeBytes: 100_000,
            warningSizeBytes: 50000,
            quarantineAfterAttempts: 2,
            quarantineGrace: 0
        )
        let buf = OfflineBuffer(directory: directory, config: config)
        let quarantined = try await buf.recordPermanentFailure(id: batch.id)
        XCTAssertTrue(quarantined, "The old build's failure plus this one reach the budget")
        let setAside = try await buf.quarantinedCount()
        XCTAssertEqual(setAside, 1)
    }
}

/// The file queued batch `id` is in.
func queuedBatchFile(_ id: String, in directory: URL) throws -> URL {
    let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
    return try XCTUnwrap(files.first { $0.pathExtension == "json" && QueuedBatchFile.batchId(of: $0) == id })
}
