// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// A completed pass publishes the claim its source makes about the history
/// behind it, asked with the cursor the pass ended on.
final class CollectorCoreCoverageTests: XCTestCase {
    private final class ClaimingSource: OmnesisSource, @unchecked Sendable {
        let id = "claiming:local"
        let displayName = "Claiming"
        let analyticsSchemas: [AnalyticsTableSchema] = []
        let claim: CollectorCore.CoverageClaim?
        private let lock = NSLock()
        private var askedWith: [SyncCursor?] = []

        init(claim: CollectorCore.CoverageClaim?) {
            self.claim = claim
        }

        var cursorsAsked: [SyncCursor?] {
            lock.lock()
            defer { lock.unlock() }
            return askedWith
        }

        func sync(cursor _: SyncCursor?) async throws -> SyncResult {
            SyncResult(records: [], tableName: nil, cursor: ["walked": .int(3)], hasMore: false)
        }

        func coverage(afterPass cursor: SyncCursor?) async -> CollectorCore.CoverageClaim? {
            record(cursor)
            return claim
        }

        private func record(_ cursor: SyncCursor?) {
            lock.lock()
            defer { lock.unlock() }
            askedWith.append(cursor)
        }
    }

    private actor Recorder {
        var completed: [CollectorCore.CoverageClaim?] = []
        func record(_ event: CollectorCore.Lifecycle) {
            if case .completed(_, _, _, _, let claim) = event { completed.append(claim) }
        }
    }

    private final class Session: URLSessionLike, @unchecked Sendable {
        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            let url = try XCTUnwrap(request.url)
            let http = try XCTUnwrap(HTTPURLResponse(
                url: url,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            ))
            return (Data("{}".utf8), http)
        }
    }

    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-core-coverage-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func run(_ source: ClaimingSource) async throws -> [CollectorCore.CoverageClaim?] {
        let gateway = try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "http://gateway.example.com:7600")),
            token: "omn_test",
            session: Session()
        )
        let buffer = OfflineBuffer(directory: directory)
        let recorder = Recorder()
        let core = CollectorCore(
            gateway: gateway,
            buffer: buffer,
            cursorStore: CursorStore(gateway: gateway),
            uploader: Uploader(gateway: gateway, buffer: buffer),
            sources: [source],
            onLifecycle: { await recorder.record($0) }
        )
        _ = await core.syncAll()
        return await recorder.completed
    }

    func testACompletedPassCarriesTheSourcesClaimForTheCursorItEndedOn() async throws {
        let claim = CollectorCore.CoverageClaim(coverage: .partial, detail: "Read 3 of 12 photos so far.")
        let source = ClaimingSource(claim: claim)

        let completed = try await run(source)

        XCTAssertEqual(completed, [claim])
        XCTAssertEqual(source.cursorsAsked, [["walked": .int(3)]])
    }

    func testASourceWithNothingToSayMakesNoClaim() async throws {
        let completed = try await run(ClaimingSource(claim: nil))

        XCTAssertEqual(completed, [nil])
    }
}
