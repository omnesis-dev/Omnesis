// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// How the Photos source paces its first walk of a large library: a page ends
/// once its time limit has passed, so slow analyses (an iCloud download, a
/// place lookup) still deliver photos within seconds, and a pass part-way
/// through the walk says how far it has got instead of looking complete.
final class PhotosSourcePacingTests: XCTestCase {
    private typealias FakePhotoLibrary = PhotosSourceTests.FakePhotoLibrary

    /// A clock that moves only when an analysis runs.
    private final class Clock: @unchecked Sendable {
        private let lock = NSLock()
        private var current = Date(timeIntervalSince1970: 1_000_000)

        func now() -> Date {
            lock.lock()
            defer { lock.unlock() }
            return current
        }

        func advance(_ seconds: TimeInterval) {
            lock.lock()
            current += seconds
            lock.unlock()
        }
    }

    /// The fake library, with every analysis taking `secondsPerAnalysis`.
    private final class SlowLibrary: PhotoLibraryReading, @unchecked Sendable {
        let inner: FakePhotoLibrary
        let clock: Clock
        let secondsPerAnalysis: TimeInterval

        init(_ inner: FakePhotoLibrary, clock: Clock, secondsPerAnalysis: TimeInterval) {
            self.inner = inner
            self.clock = clock
            self.secondsPerAnalysis = secondsPerAnalysis
        }

        var accessState: PhotosAccessState {
            inner.accessState
        }

        func fetchPage(
            phase: PhotosCursor.Phase,
            after cursor: (dateString: String, externalId: String)?,
            limit: Int
        ) async
            -> [PhotoAssetRef] {
            await inner.fetchPage(phase: phase, after: cursor, limit: limit)
        }

        func fetchRecentlyAdded(limit: Int) async -> [PhotoAssetRef] {
            await inner.fetchRecentlyAdded(limit: limit)
        }

        func assetCount() async -> Int {
            await inner.assetCount()
        }

        func fetchCompleteSnapshot() async -> PhotoLibrarySnapshot {
            await inner.fetchCompleteSnapshot()
        }

        func analyze(_ asset: PhotoAssetRef, tier: AnalysisTier) async -> PhotoAnalysisFragment {
            clock.advance(secondsPerAnalysis)
            return await inner.analyze(asset, tier: tier)
        }
    }

    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-photos-pacing-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func asset(_ index: Int) -> PhotoAssetRef {
        let date = Date(timeIntervalSince1970: TimeInterval(index))
        let id = String(format: "photo-%04d", index)
        return PhotoAssetRef(
            localIdentifier: "local-\(id)",
            externalId: id,
            creationDate: date,
            modificationDate: date,
            isScreenshot: false
        )
    }

    private func makeSource(_ library: any PhotoLibraryReading, clock: Clock) throws -> PhotosSource {
        try PhotosSource(
            library: library,
            assetIndex: AnalyzedAssetStore(directory: directory),
            gateway: GatewayClient(baseURL: XCTUnwrap(URL(string: "http://gateway.example.com:7600")), token: "omn_test"),
            pageLimit: 50,
            pageTimeLimit: 10,
            now: { clock.now() }
        )
    }

    private func syncAndBuffer(_ source: PhotosSource, cursor: SyncCursor?) async throws -> SyncResult {
        let result = try await source.sync(cursor: cursor)
        if !result.documents.isEmpty { try await source.didBuffer(result) }
        return result
    }

    func testASlowPageEndsAtItsTimeLimitAndTheWalkResumesWithoutGapsOrRepeats() async throws {
        let fake = FakePhotoLibrary()
        fake.assetsByPhase[.backfill] = (0 ..< 120).map(asset)
        let clock = Clock()
        let source = try makeSource(SlowLibrary(fake, clock: clock, secondsPerAnalysis: 4), clock: clock)

        var cursor = PhotosCursor(phase: .backfill).encode()
        var delivered: [String] = []
        var pageSizes: [Int] = []
        for _ in 0 ..< 200 {
            let result = try await syncAndBuffer(source, cursor: cursor)
            delivered += result.documents.map(\.externalId)
            pageSizes.append(result.documents.count)
            cursor = result.cursor
            if PhotosCursor.decode(from: cursor).phase == .steady { break }
            XCTAssertTrue(result.hasMore)
        }

        // 4 s per photo against a 10 s limit: three photos a page, not fifty.
        XCTAssertEqual(pageSizes.first, 3)
        XCTAssertTrue(pageSizes.allSatisfy { $0 <= 3 })
        XCTAssertEqual(delivered, (0 ..< 120).map { asset($0).externalId })
        XCTAssertEqual(PhotosCursor.decode(from: cursor).phase, .steady)
    }

    func testAPageAnalysesAtLeastOnePhotoHoweverSlow() async throws {
        let fake = FakePhotoLibrary()
        fake.assetsByPhase[.backfill] = (0 ..< 5).map(asset)
        let clock = Clock()
        let source = try makeSource(SlowLibrary(fake, clock: clock, secondsPerAnalysis: 60), clock: clock)

        let result = try await syncAndBuffer(source, cursor: PhotosCursor(phase: .backfill).encode())

        XCTAssertEqual(result.documents.map(\.externalId), [asset(0).externalId])
        XCTAssertTrue(result.hasMore)
        XCTAssertEqual(PhotosCursor.decode(from: result.cursor).walked, 1)
    }

    func testAPassPartWayThroughTheFirstWalkSaysHowFarItHasGot() async throws {
        let fake = FakePhotoLibrary()
        fake.assetsByPhase[.backfill] = (0 ..< 12).map(asset)
        let clock = Clock()
        let source = try makeSource(SlowLibrary(fake, clock: clock, secondsPerAnalysis: 4), clock: clock)

        let first = try await syncAndBuffer(source, cursor: PhotosCursor(phase: .backfill).encode())
        let claim = await source.coverage(afterPass: first.cursor)

        XCTAssertEqual(claim?.coverage, .partial)
        XCTAssertEqual(claim?.detail, PhotosSource.readingDetail(walked: 3, total: 12))
        XCTAssertTrue(claim?.detail.hasPrefix("Read 3 of 12 photos so far.") == true)
    }

    func testAWalkedLibraryMakesNoClaim() async throws {
        let fake = FakePhotoLibrary()
        fake.assetsByPhase[.backfill] = (0 ..< 3).map(asset)
        let clock = Clock()
        let source = try makeSource(SlowLibrary(fake, clock: clock, secondsPerAnalysis: 1), clock: clock)

        let walked = try await syncAndBuffer(source, cursor: PhotosCursor(phase: .backfill).encode())

        XCTAssertEqual(PhotosCursor.decode(from: walked.cursor).phase, .steady)
        let claim = await source.coverage(afterPass: walked.cursor)
        XCTAssertNil(claim)
        let steadyRewalk = PhotosCursor(phase: .steady, backfillCompletedAt: "2026-01-01T00:00:00Z").encode()
        let rewalkClaim = await source.coverage(afterPass: steadyRewalk)
        XCTAssertNil(rewalkClaim)
    }

    func testTheReadingSentenceNamesOnePhotoInTheSingular() {
        XCTAssertTrue(PhotosSource.readingDetail(walked: 0, total: 1).hasPrefix("Read 0 of 1 photo so far."))
    }
}
