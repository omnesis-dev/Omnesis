// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What a document sync does to the record of small copies, and what the
/// record can never do to a sync.
final class PhotosSourceCopiesTests: XCTestCase {
    private var directory: URL!

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("omnesis-photos-copies-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func makeGateway() throws -> GatewayClient {
        try GatewayClient(
            baseURL: XCTUnwrap(URL(string: "https://gateway.example.com:7600")),
            token: "omn_test",
            session: PhotosSourceTests.StubSession()
        )
    }

    func testAStreamSentFromTheStartForgetsItsCopiesAndLaterPagesKeepThem() async throws {
        let copies = PhotoCopyStore(directory: directory)
        let library = PhotosSourceTests.FakePhotoLibrary()
        library.assetsByPhase[.backfill] = [.copyFixture("a", created: Date().addingTimeInterval(-40 * 86400))]
        let source = try PhotosSource(
            library: library,
            assetIndex: AnalyzedAssetStore(directory: directory),
            gateway: makeGateway(),
            copies: copies
        )
        func keepACopy() async throws {
            let opened = try await copies.open(scope: "phone-1#0")
            await copies.record(PhotoCopyRecord(state: .sent, version: 1), for: "a", generation: opened.generation)
            try await copies.flush()
        }
        try await keepACopy()
        let first = try await source.sync(cursor: nil)
        let afterReplay = try await copies.open(scope: "phone-1#0")
        XCTAssertTrue(afterReplay.records.isEmpty)

        try await keepACopy()
        _ = try await source.sync(cursor: first.cursor)
        let afterPage = try await copies.open(scope: "phone-1#0")
        XCTAssertEqual(afterPage.records.count, 1)
    }

    func testAnUnreadableCopyRecordNeverFailsTheSync() async throws {
        let copiesDirectory = directory.appendingPathComponent("copies")
        _ = try await PhotoCopyStore(directory: copiesDirectory).open(scope: "phone-1#0")
        let file = copiesDirectory.appendingPathComponent("photos-copies.json")
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: file.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path) }
        let library = PhotosSourceTests.FakePhotoLibrary()
        library.recentlyAdded = [.copyFixture("a", created: Date())]
        let source = try PhotosSource(
            library: library,
            assetIndex: AnalyzedAssetStore(directory: directory),
            gateway: makeGateway(),
            copies: PhotoCopyStore(directory: copiesDirectory)
        )
        let result = try await source.sync(cursor: nil)
        XCTAssertEqual(result.documents.count, 1)
    }
}
