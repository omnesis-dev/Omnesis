// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What a pass tells the gateway about how current it leaves its source, and
/// that nothing about the report reaches the pass itself.
final class SourceFrontierReportTests: XCTestCase {
    private final class PagedSource: OmnesisSource, @unchecked Sendable {
        let id = "paged:local"
        let displayName = "Paged"
        let analyticsSchemas: [AnalyticsTableSchema] = []
        private let pages: [Result<SyncResult, URLError>]
        private let lock = NSLock()
        private var next = 0

        init(_ pages: [Result<SyncResult, URLError>]) {
            self.pages = pages
        }

        func sync(cursor _: SyncCursor?) async throws -> SyncResult {
            try nextPage().get()
        }

        private func nextPage() -> Result<SyncResult, URLError> {
            lock.lock()
            defer { lock.unlock() }
            defer { next += 1 }
            return pages[next % pages.count]
        }
    }

    /// Answers every request with 200 and `{}` except where a path suffix is given a status.
    private final class Session: URLSessionLike, @unchecked Sendable {
        private let lock = NSLock()
        private var statuses: [String: Int]
        private var seen: [(path: String, body: Data)] = []

        init(_ statuses: [String: Int] = [:]) {
            self.statuses = statuses
        }

        var requests: [(path: String, body: Data)] {
            lock.withLock { seen }
        }

        var reports: [[String: Any]] {
            requests.filter { $0.path.hasSuffix("/frontier") }.compactMap {
                (try? JSONSerialization.jsonObject(with: $0.body)) as? [String: Any]
            }
        }

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            let url = try XCTUnwrap(request.url)
            let status = lock.withLock {
                seen.append((url.path, request.httpBody ?? Data()))
                return statuses.first { url.path.hasSuffix($0.key) }?.value ?? 200
            }
            let http = try XCTUnwrap(HTTPURLResponse(
                url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil
            ))
            return (Data("{}".utf8), http)
        }
    }

    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-frontier-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func page(
        rows: Int = 1,
        hasMore: Bool = false,
        reading: SourceReading = .whole
    )
        -> Result<SyncResult, URLError> {
        .success(SyncResult(
            records: (0 ..< rows).map { ["id": .string("row-\($0)")] },
            tableName: "paged",
            cursor: ["page": .int(1)],
            hasMore: hasMore,
            reading: reading
        ))
    }

    private func makeCore(_ source: PagedSource, session: Session, buffer: OfflineBuffer? = nil) throws -> CollectorCore {
        let gateway = try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "http://gateway.example.com:7600")), token: "omn_test", session: session
        )
        let buffer = buffer ?? OfflineBuffer(directory: directory)
        return CollectorCore(
            gateway: gateway,
            buffer: buffer,
            cursorStore: CursorStore(gateway: gateway),
            uploader: Uploader(gateway: gateway, buffer: buffer),
            sources: [source]
        )
    }

    private func date(_ value: Any?) throws -> Date {
        let text = try XCTUnwrap(value as? String)
        XCTAssertTrue(text.hasSuffix("Z"), text)
        return try Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    func testADeliveredPassReportsWhenItBeganReadingAsItsLastRequest() async throws {
        let session = Session()
        let core = try makeCore(PagedSource([page(hasMore: true), page()]), session: session)
        let before = Date()

        let summary = await core.syncAll().first

        XCTAssertNil(summary?.error)
        XCTAssertEqual(session.reports.count, 1)
        XCTAssertEqual(session.requests.last?.path, "/sync-state/paged:local/frontier")
        let report = try XCTUnwrap(session.reports.first)
        let readStarted = try date(report["readStartedAt"])
        XCTAssertGreaterThan(readStarted, before.addingTimeInterval(-0.01))
        XCTAssertLessThanOrEqual(readStarted, try date(report["sentAt"]))
        XCTAssertEqual(report["normalDelayMs"] as? Int, 86_400_000)
        XCTAssertEqual(Set(report.keys), ["readStartedAt", "sentAt", "normalDelayMs"])
    }

    func testWhatIsStillQueuedIsReportedWithItsOldestDate() async throws {
        let session = Session(["/analytics/ingest": 503])
        let core = try makeCore(PagedSource([page()]), session: session)

        _ = await core.syncAll()

        let queued = try XCTUnwrap(session.reports.first?["queued"] as? [String: Any])
        XCTAssertEqual(queued["count"] as? Int, 1)
        XCTAssertEqual(try date(queued["oldestAt"]).timeIntervalSinceNow, 0, accuracy: 60)
    }

    func testWhatASourceCannotReachIsNamedOnce() async throws {
        let session = Session()
        let partial = SourceReading.partial(gap: "Two albums")
        let core = try makeCore(
            PagedSource([page(hasMore: true, reading: partial), page(reading: partial)]), session: session
        )

        _ = await core.syncAll()

        XCTAssertEqual(session.reports.first?["gaps"] as? [String], ["Two albums"])
    }

    func testAPassThatCouldNotReadReportsNothing() async throws {
        for pages in [[page(rows: 0, reading: .unread)], [.failure(URLError(.cannotParseResponse))]] {
            let session = Session()
            _ = try await makeCore(PagedSource(pages), session: session).syncAll()
            XCTAssertTrue(session.reports.isEmpty)
        }
    }

    func testAPassCutShortBeforeTheEndDoesNotMoveTheDate() async throws {
        let session = Session()
        let core = try makeCore(
            PagedSource([page(hasMore: true), .failure(URLError(.cannotParseResponse))]), session: session
        )

        _ = await core.syncAll()

        XCTAssertTrue(session.reports.isEmpty)
    }

    func testAGatewayWithoutReportsIsAskedOnce() async throws {
        let session = Session(["/frontier": 404])
        let core = try makeCore(PagedSource([page()]), session: session)

        let first = await core.syncAll().first
        _ = await core.syncAll()

        XCTAssertNil(first?.error)
        XCTAssertNotNil(first?.completedAt)
        XCTAssertEqual(session.reports.count, 1)
    }

    func testARefusedReportLeavesThePassAloneAndIsNotRepeated() async throws {
        let session = Session(["/frontier": 500])
        let core = try makeCore(PagedSource([page()]), session: session)

        let summary = await core.syncAll().first

        XCTAssertNil(summary?.error)
        XCTAssertNotNil(summary?.completedAt)
        XCTAssertEqual(summary?.remaining, 0)
        XCTAssertEqual(session.reports.count, 1)
        _ = await core.syncAll()
        XCTAssertEqual(session.reports.count, 2)
    }

    func testDataSetAsideIsAGapUntilTheOwnerDiscardsIt() async throws {
        let session = Session()
        let buffer = OfflineBuffer(
            directory: directory,
            config: .init(
                maxSizeBytes: 1_000_000, warningSizeBytes: 500_000, quarantineAfterAttempts: 1, quarantineGrace: 0
            )
        )
        let refused = batch(Batch.makeId(sourceId: "paged:local"), source: "paged:local")
        try await buffer.enqueue(refused)
        let didSetAside = try await buffer.recordPermanentFailure(id: refused.id)
        XCTAssertTrue(didSetAside)
        let core = try makeCore(PagedSource([page()]), session: session, buffer: buffer)

        _ = await core.syncAll()

        XCTAssertEqual(session.reports.last?["gaps"] as? [String], ["Data this phone could not deliver"])
        XCTAssertNil(session.reports.last?["queued"])
        let other = try await buffer.backlog(forSourceId: "other:local")
        XCTAssertFalse(other.hasSetAside)

        _ = try await buffer.discardQuarantined()
        _ = await core.syncAll()

        XCTAssertEqual(session.reports.count, 2)
        XCTAssertNil(session.reports.last?["gaps"])
    }

    // MARK: - Backlog

    private func batch(_ id: String, source: String) -> Batch {
        Batch(id: id, sourceId: source, tableName: "paged", records: [], schema: nil, deletedIds: [], createdAt: Date())
    }

    func testABacklogCountsOneSourcesBatchesWhateverTheirIdsCarry() async throws {
        let buffer = OfflineBuffer(directory: directory)
        let old = Date(timeIntervalSince1970: 1_900_000_000)
        try await buffer.enqueue(batch(Batch.makeId(now: old.addingTimeInterval(60), sourceId: "paged:local"), source: "paged:local"))
        try await buffer.enqueue(batch(Batch.makeId(now: old), source: "paged:local"))
        try await buffer.enqueue(batch(Batch.makeId(now: old), source: "other:local"))
        try await buffer.enqueue(batch(Batch.makeId(now: old, sourceId: "other:local"), source: "other:local"))

        let backlog = try await buffer.backlog(forSourceId: "paged:local")

        XCTAssertEqual(backlog.count, 2)
        XCTAssertEqual(try XCTUnwrap(backlog.oldestAt).timeIntervalSince(old), 0, accuracy: 0.01)
        let none = try await buffer.backlog(forSourceId: "third:local")
        XCTAssertEqual(none, .init(count: 0, oldestAt: nil, hasSetAside: false))
    }
}
