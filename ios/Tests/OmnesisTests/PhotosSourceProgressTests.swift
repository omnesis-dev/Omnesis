// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the Photos source reports while it goes through the library and its
/// new arrivals: every asset it walks counts, sent or skipped, against the
/// library's size, and new photos are analysed a few per page so each page
/// delivers.
final class PhotosSourceProgressTests: XCTestCase {
    private typealias FakePhotoLibrary = PhotosSourceTests.FakePhotoLibrary

    private actor Reports {
        private(set) var all: [SourceProgress] = []
        func append(_ progress: SourceProgress) {
            all.append(progress)
        }
    }

    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("omnesis-photos-progress-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func asset(_ id: String, second: Int, screenshot: Bool = false) -> PhotoAssetRef {
        let date = Date(timeIntervalSince1970: TimeInterval(second))
        return PhotoAssetRef(
            localIdentifier: "local-\(id)",
            externalId: id,
            creationDate: date,
            modificationDate: date,
            isScreenshot: screenshot
        )
    }

    private func makeSource(
        _ library: FakePhotoLibrary,
        index: AnalyzedAssetStore? = nil,
        pageLimit: Int = 3,
        newPhotosPerPage: Int = 2
    ) throws
        -> PhotosSource {
        try PhotosSource(
            library: library,
            assetIndex: index ?? AnalyzedAssetStore(directory: directory),
            gateway: GatewayClient(baseURL: XCTUnwrap(URL(string: "http://gateway.example.com:7600")), token: "omn_test"),
            pageLimit: pageLimit,
            newPhotosPerPage: newPhotosPerPage
        )
    }

    /// One page as the collector runs it: read with a reporter, then
    /// acknowledge what it queued.
    private func page(
        _ source: PhotosSource,
        cursor: SyncCursor?,
        reports: Reports
    ) async throws
        -> SyncResult {
        let result = try await source.sync(cursor: cursor, progress: SourceProgressReporter { await reports.append($0) })
        if !result.documents.isEmpty { try await source.didBuffer(result) }
        return result
    }

    private func walkReports(_ reports: [SourceProgress]) -> [SourceProgress] {
        reports.filter { $0.phase == PhotosSource.ProgressPhase.checkingLibrary }
    }

    // MARK: - The library walk

    func testWalkCountsAssetsAlreadySentAgainstTheLibrarySize() async throws {
        let library = FakePhotoLibrary()
        let assets = (0 ..< 5).map { asset("walk-\($0)", second: $0 + 1) }
        library.assetsByPhase[.steady] = assets
        library.libraryCount = 5
        let index = AnalyzedAssetStore(directory: directory)
        for item in assets {
            await index.record(localIdentifier: item.localIdentifier, richlyAnalyzed: true)
        }
        let source = try makeSource(library, index: index)
        let reports = Reports()

        let first = try await page(source, cursor: PhotosCursor(phase: .steady).encode(), reports: reports)
        XCTAssertTrue(first.documents.isEmpty, "everything was sent already")
        let firstWalk = await walkReports(reports.all)
        XCTAssertEqual(firstWalk.map(\.processed), [0, 0, 1, 2, 3], "each skipped asset still counts")
        XCTAssertEqual(Set(firstWalk.map(\.total)), [5])
        XCTAssertEqual(PhotosCursor.decode(from: first.cursor).walked, 3)

        let second = try await page(source, cursor: first.cursor, reports: reports)
        let secondWalk = await walkReports(reports.all).dropFirst(firstWalk.count)
        XCTAssertEqual(secondWalk.first?.processed, 3, "the next page resumes the walk's count")
        XCTAssertEqual(secondWalk.last?.processed, 5)
        XCTAssertEqual(PhotosCursor.decode(from: second.cursor).walked, 0, "the steady walk wrapped and starts again")
    }

    func testBackfillWalkCarriesItsCountAcrossPhasesAndResetsOnReachingSteady() async throws {
        let library = FakePhotoLibrary()
        library.assetsByPhase[.screenshots] = [asset("shot-1", second: 1, screenshot: true)]
        library.assetsByPhase[.recent] = [asset("recent-1", second: 2), asset("recent-2", second: 3)]
        library.assetsByPhase[.backfill] = [asset("old-1", second: 0)]
        let source = try makeSource(library, pageLimit: 10)
        let reports = Reports()

        var cursor: SyncCursor?
        var walkedAfterEachPage: [Int] = []
        for _ in 0 ..< 3 {
            let result = try await page(source, cursor: cursor, reports: reports)
            cursor = result.cursor
            walkedAfterEachPage.append(PhotosCursor.decode(from: cursor).walked)
        }
        XCTAssertEqual(walkedAfterEachPage, [1, 3, 0], "screenshots, then recent, then the walk ends in steady")
        let walk = await walkReports(reports.all)
        XCTAssertEqual(walk.last, SourceProgress(phase: PhotosSource.ProgressPhase.checkingLibrary, processed: 4, total: 4))
        XCTAssertEqual(walk.map(\.processed), walk.map(\.processed).sorted(), "the count only moves forward")
    }

    func testOldCursorWithoutAWalkCountStartsCountingAtZero() {
        let decoded = PhotosCursor.decode(from: ["phase": .string("backfill"), "accessEpoch": .int(0)])
        XCTAssertEqual(decoded.walked, 0)
        XCTAssertEqual(decoded.passAnalysed, 0)
        XCTAssertNil(PhotosCursor(phase: .steady).encode()["walked"], "a zero count adds nothing to the cursor")
        let round = PhotosCursor(phase: .recent, walked: 12, passAnalysed: 3)
        XCTAssertEqual(PhotosCursor.decode(from: round.encode()), round)
    }

    // MARK: - New photos

    func testNewPhotosAreAnalysedAFewPerPageWithAPassWideCount() async throws {
        let library = FakePhotoLibrary()
        library.recentlyAdded = (0 ..< 5).map { asset("new-\($0)", second: 100 + $0) }
        let source = try makeSource(library, newPhotosPerPage: 2)
        let reports = Reports()

        var cursor = try XCTUnwrap(source.beginPass(cursor: PhotosCursor(phase: .steady).encode()))
        var perPage: [Int] = []
        var more = true
        while more, perPage.count < 10 {
            let result = try await page(source, cursor: cursor, reports: reports)
            perPage.append(result.documents.count)
            cursor = result.cursor
            more = result.hasMore
        }
        XCTAssertEqual(perPage, [2, 2, 1], "each page delivers what it analysed")
        XCTAssertEqual(library.analyzeCalls.count, 5)

        let analysing = await reports.all.filter { $0.phase == PhotosSource.ProgressPhase.analysingNewPhotos }
        XCTAssertEqual(Set(analysing.map(\.total)), [5], "the total is the pass's, not each page's")
        XCTAssertEqual(analysing.last?.processed, 5)
        XCTAssertEqual(analysing.map(\.processed), analysing.map(\.processed).sorted())

        let nextPass = try XCTUnwrap(source.beginPass(cursor: cursor))
        XCTAssertEqual(PhotosCursor.decode(from: nextPass).passAnalysed, 0, "a new pass counts afresh")
    }

    func testNothingToAnalyseReportsNoAnalysisPhase() async throws {
        let library = FakePhotoLibrary()
        let item = asset("seen", second: 7)
        library.recentlyAdded = [item]
        let index = AnalyzedAssetStore(directory: directory)
        await index.record(localIdentifier: item.localIdentifier, richlyAnalyzed: true)
        let source = try makeSource(library, index: index)
        let reports = Reports()

        let result = try await page(source, cursor: PhotosCursor(phase: .steady).encode(), reports: reports)
        XCTAssertFalse(result.hasMore)
        let phases = await Set(reports.all.compactMap(\.phase))
        XCTAssertEqual(phases, [PhotosSource.ProgressPhase.checkingLibrary])
    }

    func testBeginPassKeepsAMissingCursorMissing() throws {
        let source = try makeSource(FakePhotoLibrary())
        XCTAssertNil(source.beginPass(cursor: nil), "a missing cursor is what replays the stream")
    }
}
