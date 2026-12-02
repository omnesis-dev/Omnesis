// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A gateway that answers every upload with a refusal is reachable and is
/// telling the phone why its data did not land. The source's status must say
/// so — a pass that read pages the gateway then refused is a failed sync, not
/// "N processed" — and the refused data must stay queued for the moment the
/// gateway takes it.
final class GatewayRefusalTests: XCTestCase {
    private var directory: URL!

    private static let sourceId = "apple-health:local"
    private static let shareMessage =
        "Analytics table health_body also holds rows of another apple-health account"
    private static let shareRefusal =
        #"{"error":"\#(shareMessage)","code":"ANALYTICS_TABLE_NOT_SHAREABLE"}"#

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-refusal-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func buffer(in directory: URL? = nil) -> OfflineBuffer {
        OfflineBuffer(
            directory: directory ?? self.directory,
            config: OfflineBuffer.Config(
                maxSizeBytes: 1_000_000,
                warningSizeBytes: 500_000,
                quarantineAfterAttempts: 2,
                quarantineGrace: 0,
                maxQuarantinedBatches: 25
            )
        )
    }

    /// A gateway whose `/analytics/ingest` answers `ingest()`, and whose
    /// cursor routes behave as a fresh gateway's.
    private func gateway(
        session: CollectorCoreTests.MockSession,
        ingest: @escaping @Sendable () -> (Int, String)
    ) throws
        -> GatewayClient {
        session.responder = { req in
            let path = req.url?.path ?? ""
            let (status, body): (Int, String) = if path == "/analytics/ingest" {
                ingest()
            } else if path.hasPrefix("/sync-state/"), req.httpMethod == "GET" {
                (404, "")
            } else {
                (200, #"{"ok":true}"#)
            }
            let http = HTTPURLResponse(
                url: req.url!,
                statusCode: status,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            return (Data(body.utf8), http)
        }
        return try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "http://gateway.invalid:7600")),
            token: "omn_test",
            session: session
        )
    }

    private func enqueueOne(_ buf: OfflineBuffer) async throws {
        try await buf.enqueue(Batch(
            id: Batch.makeId(),
            sourceId: Self.sourceId,
            tableName: "health_body",
            records: [["id": .string("sample-1"), "value": .double(70)]],
            schema: nil,
            deletedIds: [],
            createdAt: Date()
        ))
    }

    // MARK: - Uploader

    func testATableAnotherAccountSharesIsReportedAndNeverCostsTheBatch() async throws {
        let buf = buffer()
        try await enqueueOne(buf)
        let session = CollectorCoreTests.MockSession()
        let uploader = try Uploader(gateway: gateway(session: session) { (409, Self.shareRefusal) }, buffer: buf)

        for _ in 0 ..< 6 {
            let stats = try await uploader.drain()
            XCTAssertEqual(stats.refused, [GatewayRefusal(sourceId: Self.sourceId, message: Self.shareMessage)])
            XCTAssertEqual(stats.failedSources, [Self.sourceId], "the source's later batches wait behind it")
            XCTAssertEqual(stats.failed, 0, "the gateway answered: this is no outage")
            XCTAssertEqual(DrainOutcome(stats), .refused)
        }

        let remaining = try await buf.count()
        XCTAssertEqual(remaining, 1, "the refused batch stays queued")
        let setAside = try await buf.quarantinedCount()
        XCTAssertEqual(setAside, 0, "a refusal the operator can lift must not cost the data")
    }

    func testAGatewayFailureItExplainsIsReportedAndKeepsTheBatch() async throws {
        let buf = buffer()
        try await enqueueOne(buf)
        let session = CollectorCoreTests.MockSession()
        let failure = #"{"error":"Internal server error","code":"INTERNAL_ERROR"}"#
        let uploader = try Uploader(gateway: gateway(session: session) { (500, failure) }, buffer: buf)

        for _ in 0 ..< 4 {
            let stats = try await uploader.drain()
            XCTAssertEqual(stats.refused, [GatewayRefusal(sourceId: Self.sourceId, message: "Internal server error")])
        }
        let remaining = try await buf.count()
        XCTAssertEqual(remaining, 1)
        let setAside = try await buf.quarantinedCount()
        XCTAssertEqual(setAside, 0)
    }

    func testAProxyErrorSaysNothingAboutTheSource() async throws {
        for (status, body) in [(502, "<html>Bad gateway</html>"), (503, #"{"error":"busy","code":"SERVICE_UNAVAILABLE"}"#)] {
            let dir = directory.appendingPathComponent("\(status)")
            let buf = buffer(in: dir)
            try await enqueueOne(buf)
            let session = CollectorCoreTests.MockSession()
            let uploader = try Uploader(gateway: gateway(session: session) { (status, body) }, buffer: buf)

            let stats = try await uploader.drain()

            XCTAssertEqual(stats.refused, [], "\(status) is about the path to the gateway")
            XCTAssertEqual(stats.failed, 1)
        }
    }

    func testAVerdictOnThePayloadIsReportedAndStillLeavesTheQueue() async throws {
        let buf = buffer()
        try await enqueueOne(buf)
        let session = CollectorCoreTests.MockSession()
        let verdict = #"{"error":"Validation failed","code":"VALIDATION_ERROR"}"#
        let uploader = try Uploader(gateway: gateway(session: session) { (400, verdict) }, buffer: buf)

        let first = try await uploader.drain()
        XCTAssertEqual(first.refused, [GatewayRefusal(sourceId: Self.sourceId, message: "Validation failed")])
        XCTAssertEqual(first.failedSources, [], "a verdict does not hold the source's later batches")
        _ = try await uploader.drain()

        let setAside = try await buf.quarantinedCount()
        XCTAssertEqual(setAside, 1)
    }

    // MARK: - A pass

    private actor LifecycleRecorder {
        private(set) var events: [CollectorCore.Lifecycle] = []
        func record(_ event: CollectorCore.Lifecycle) {
            events.append(event)
        }
    }

    private final class Answers: @unchecked Sendable {
        private let lock = NSLock()
        private var refusing = true
        func accept() {
            lock.lock()
            refusing = false
            lock.unlock()
        }

        func ingest() -> (Int, String) {
            lock.lock()
            defer { lock.unlock() }
            return refusing ? (409, GatewayRefusalTests.shareRefusal) : (200, #"{"ingested":1,"deleted":1}"#)
        }
    }

    private func page(_ anchor: String, hasMore: Bool) -> SyncResult {
        SyncResult(
            records: [["id": .string("sample-\(anchor)"), "value": .double(70)]],
            tableName: "health_body",
            schema: nil,
            cursor: ["anchor": .string(anchor)],
            hasMore: hasMore
        )
    }

    func testAPassWhoseUploadsAreRefusedIsAnErrorAndItsDataDeliversLater() async throws {
        let answers = Answers()
        let session = CollectorCoreTests.MockSession()
        let gateway = try gateway(session: session) { answers.ingest() }
        let buffer = buffer()
        let recorder = LifecycleRecorder()
        let source = CollectorCoreTests.MockSource(
            id: Self.sourceId,
            pages: [page("a1", hasMore: true), page("a2", hasMore: false)]
        )
        let core = CollectorCore(
            gateway: gateway,
            buffer: buffer,
            cursorStore: CursorStore(gateway: gateway),
            uploader: Uploader(gateway: gateway, buffer: buffer),
            sources: [source],
            onLifecycle: { await recorder.record($0) }
        )

        let refused = await core.sync(sourceId: Self.sourceId)

        XCTAssertEqual(refused?.error, Self.shareMessage, "the pass reports the gateway's refusal")
        // The pages are durable in the buffer, so the cursor moves on past
        // them; it is the queued batches, not a re-read, that deliver them.
        XCTAssertEqual(source.callCount, 2)
        XCTAssertEqual(refused?.uploaded, 0)
        XCTAssertEqual(refused?.remaining, 2, "both pages are queued, not lost")
        let events = await recorder.events
        XCTAssertFalse(
            events.contains { if case .completed = $0 { true } else { false } },
            "a refused pass must never report itself completed: \(events)"
        )
        guard case .error(let sourceId, _, let message) = events.last else {
            return XCTFail("the pass should end in an error: \(events)")
        }
        XCTAssertEqual(sourceId, Self.sourceId)
        XCTAssertEqual(message, Self.shareMessage)

        // The operator removes the other account; the next pass delivers what
        // the refused one queued and completes.
        answers.accept()
        let delivered = await core.sync(sourceId: Self.sourceId)

        XCTAssertNil(delivered?.error)
        XCTAssertEqual(delivered?.remaining, 0)
        XCTAssertEqual(delivered?.uploaded, 2)
        let after = await recorder.events
        guard case .completed = after.last else {
            return XCTFail("the delivering pass should complete: \(after)")
        }
    }
}
