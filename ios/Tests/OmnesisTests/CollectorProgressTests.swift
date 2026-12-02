// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// How a pass's progress travels from a source to the sync status: what the
/// source reports is published with its phase and total, a burst of per-item
/// reports costs a bounded number of status events, a source that reports
/// nothing still shows its queued items, and nothing is published after the
/// pass has ended — however it ended.
final class CollectorProgressTests: XCTestCase {
    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-collector-progress-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    // MARK: - Fixtures

    private struct Failure: Error {}

    /// Reports `items` per-item progress in one phase, then ends with
    /// `ending`: a page of one record, a thrown error, or a cancellation.
    private struct ReportingSource: OmnesisSource {
        let id = "mock:progress"
        let displayName = "Mock"
        let analyticsSchemas: [AnalyticsTableSchema] = []
        var items = 3
        var ending = ReportingSourceEnding.page
        /// A report the source fires without waiting for, after it returns.
        var lateReport = false

        func sync(cursor: SyncCursor?) async throws -> SyncResult {
            try await sync(cursor: cursor, progress: .ignored)
        }

        func sync(cursor _: SyncCursor?, progress: SourceProgressReporter) async throws -> SyncResult {
            for index in 0 ... items {
                await progress.report(phase: "Checking the list", processed: index, total: items)
            }
            if lateReport {
                Task {
                    try? await Task.sleep(nanoseconds: 300_000_000)
                    await progress.report(phase: "Too late", processed: 1, total: 1)
                }
            }
            switch ending {
            case .page:
                return SyncResult(
                    records: [["id": .string("row-1")]],
                    tableName: "progress_rows",
                    cursor: ["done": .bool(true)],
                    hasMore: false
                )
            case .failure:
                throw Failure()
            case .cancellation:
                throw CancellationError()
            }
        }
    }

    /// A source that reports nothing and returns two pages.
    private actor SilentSource: OmnesisSource {
        nonisolated let id = "mock:silent"
        nonisolated let displayName = "Silent"
        nonisolated let analyticsSchemas: [AnalyticsTableSchema] = []
        private var page = 0

        func sync(cursor _: SyncCursor?) async throws -> SyncResult {
            page += 1
            return SyncResult(
                records: (0 ..< page).map { ["id": .string("row-\(page)-\($0)")] },
                tableName: "silent_rows",
                cursor: ["page": .int(Int64(page))],
                hasMore: page < 2
            )
        }
    }

    private struct MockSession: URLSessionLike {
        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            let url = request.url!
            let notFound = url.path.hasPrefix("/sync-state/") && request.httpMethod == "GET"
            let http = HTTPURLResponse(
                url: url,
                statusCode: notFound ? 404 : 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            )!
            return (Data((notFound ? "" : "{\"ingested\":0}").utf8), http)
        }
    }

    private actor Recorder {
        private(set) var events: [CollectorCore.Lifecycle] = []
        func record(_ event: CollectorCore.Lifecycle) {
            events.append(event)
        }

        var progress: [SourceProgress] {
            events.compactMap { if case .progress(_, _, let progress) = $0 { progress } else { nil } }
        }
    }

    private func run(_ source: any OmnesisSource, interval: TimeInterval) async throws -> Recorder {
        let gateway = try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "http://gateway.example.com:7600")),
            token: "omn_test",
            session: MockSession()
        )
        let buffer = OfflineBuffer(directory: directory)
        let recorder = Recorder()
        let core = CollectorCore(
            gateway: gateway,
            buffer: buffer,
            cursorStore: CursorStore(gateway: gateway),
            uploader: Uploader(gateway: gateway, buffer: buffer),
            sources: [source],
            onLifecycle: { await recorder.record($0) },
            progressInterval: interval
        )
        _ = await core.syncAll()
        return recorder
    }

    private func isTerminal(_ event: CollectorCore.Lifecycle) -> Bool {
        switch event {
        case .completed, .error, .idle: true
        case .started, .progress, .sourceRejected: false
        }
    }

    // MARK: - Tests

    func testEveryReportIsPublishedWithItsPhaseAndTotalWhenUnthrottled() async throws {
        let recorder = try await run(ReportingSource(items: 3), interval: 0)
        let progress = await recorder.progress
        XCTAssertEqual(progress.map(\.processed), [0, 1, 2, 3])
        XCTAssertTrue(progress.allSatisfy { $0.phase == "Checking the list" && $0.total == 3 })
        let events = await recorder.events
        XCTAssertTrue(events.last.map(isTerminal) ?? false)
        guard case .completed = events.last else { return XCTFail("expected completion, got \(String(describing: events.last))") }
    }

    func testABurstOfReportsPublishesThePhaseStartAndItsEndOnly() async throws {
        let recorder = try await run(ReportingSource(items: 500), interval: 3600)
        let progress = await recorder.progress
        XCTAssertEqual(progress.map(\.processed), [0, 500], "the first report of a phase and its completion")
    }

    func testASourceThatReportsNothingShowsItsQueuedItems() async throws {
        let recorder = try await run(SilentSource(), interval: 0)
        let progress = await recorder.progress
        XCTAssertEqual(progress, [SourceProgress(phase: nil, processed: 1), SourceProgress(phase: nil, processed: 3)])
    }

    func testAFailedPassEndsInErrorWithNothingAfterIt() async throws {
        let recorder = try await run(ReportingSource(items: 2, ending: .failure), interval: 0)
        let events = await recorder.events
        guard case .error = events.last else { return XCTFail("expected an error, got \(String(describing: events.last))") }
        XCTAssertFalse(events.dropLast().contains(where: isTerminal))
    }

    func testACancelledPassEndsIdleWithNothingAfterIt() async throws {
        let recorder = try await run(ReportingSource(items: 2, ending: .cancellation), interval: 0)
        let events = await recorder.events
        guard case .idle = events.last else { return XCTFail("expected idle, got \(String(describing: events.last))") }
    }

    func testAReportArrivingAfterThePassEndedIsDropped() async throws {
        let recorder = try await run(ReportingSource(items: 1, lateReport: true), interval: 0)
        try await Task.sleep(nanoseconds: 800_000_000)
        let events = await recorder.events
        XCTAssertTrue(events.last.map(isTerminal) ?? false, "the terminal status stays last: \(events)")
        let phases = await recorder.progress.compactMap(\.phase)
        XCTAssertFalse(phases.contains("Too late"))
    }
}

/// How `CollectorProgressTests.ReportingSource` ends its page.
private enum ReportingSourceEnding {
    case page
    case failure
    case cancellation
}
