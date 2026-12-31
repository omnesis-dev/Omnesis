// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// iCloud completes a photo's identifier after taking the photo in, often once
/// its document is already on the gateway under the earlier one.
final class PhotoLateIdentifierTests: XCTestCase {
    private var directory: URL!
    private let clock = PhotoCopyClock()
    private let gateway = FakePhotoCopyGateway()
    private let early = "PHOTO-1:001:"
    private let late = "PHOTO-1:001:checksum"

    override func setUp() {
        super.setUp()
        directory = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("omnesis-late-id-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    private func photo(_ externalId: String) -> PhotoAssetRef {
        PhotoAssetRef(
            localIdentifier: "local-1",
            externalId: externalId,
            creationDate: clock.now,
            modificationDate: clock.now,
            isScreenshot: false
        )
    }

    private func source(
        _ library: PhotosSourceTests.FakePhotoLibrary,
        index: AnalyzedAssetStore,
        session: PhotosSourceTests.StubSession = .init()
    ) throws
        -> PhotosSource {
        try PhotosSource(
            library: library,
            assetIndex: index,
            gateway: GatewayClient(
                baseURL: XCTUnwrap(URL(string: "http://gateway.example:7600")),
                token: "omn_test",
                session: session
            )
        )
    }

    private func uploader(_ library: FakePhotoCopyLibrary, index: AnalyzedAssetStore) -> PhotoCopyUploader {
        PhotoCopyUploader(
            scope: .init(deviceId: "phone-1", accessEpoch: 0),
            library: library,
            gateway: gateway,
            assetIndex: index,
            store: PhotoCopyStore(directory: directory, now: { [clock] in clock.now }),
            network: { .unmetered },
            now: { [clock] in clock.now }
        )
    }

    func testTheCopyGoesToTheDocumentPushedUnderTheEarlierId() async throws {
        let library = PhotosSourceTests.FakePhotoLibrary()
        library.recentlyAdded = [photo(early)]
        let index = AnalyzedAssetStore(directory: directory)
        _ = try await source(library, index: index).syncAndBuffer(cursor: PhotosCursor(phase: .steady).encode())

        // A new launch, after iCloud completed the identifier.
        let relaunched = AnalyzedAssetStore(directory: directory)
        _ = await uploader(FakePhotoCopyLibrary([photo(late)]), index: relaunched).runPass()

        XCTAssertEqual(gateway.uploads.map(\.id), [early])
    }

    func testAPhotoWhoseIdChangedIsStillReportedPresentUnderItsDocumentsId() async throws {
        let library = PhotosSourceTests.FakePhotoLibrary()
        library.allExternalIds = [late]
        let index = AnalyzedAssetStore(directory: directory)
        await index.record(localIdentifier: "local-\(late)", richlyAnalyzed: true, externalId: early)
        let session = PhotosSourceTests.StubSession()

        let outcome = try await source(library, index: index, session: session).reconcileDeletions()

        XCTAssertEqual(outcome, .performed)
        let request = try XCTUnwrap(session.requests.first)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any])
        XCTAssertEqual(body["presentExternalIds"] as? [String], [early])
    }

    func testRichAnalysisOfAPhotoAlreadyPushedKeepsItsDocument() async throws {
        let library = PhotosSourceTests.FakePhotoLibrary()
        library.recentlyAdded = [photo(late)]
        let index = AnalyzedAssetStore(directory: directory)
        await index.record(localIdentifier: "local-1", richlyAnalyzed: false, externalId: early)

        let result = try await source(library, index: index).syncAndBuffer(cursor: PhotosCursor(phase: .steady).encode())

        XCTAssertEqual(result.documents.map(\.externalId), [early])
    }

    func testAMissingDocumentWithNoRecordedIdIsPushedAgainAndItsCopyFollows() async throws {
        // What a version of the app that kept no ids left behind.
        let index = AnalyzedAssetStore(directory: directory)
        await index.record(localIdentifier: "local-1", richlyAnalyzed: true)
        gateway.answers = [late: .documentMissing]
        let copies = FakePhotoCopyLibrary([photo(late)])
        _ = await uploader(copies, index: index).runPass()

        let library = PhotosSourceTests.FakePhotoLibrary()
        library.recentlyAdded = [photo(late)]
        let result = try await source(library, index: index).syncAndBuffer(cursor: PhotosCursor(phase: .steady).encode())
        XCTAssertEqual(result.documents.map(\.externalId), [late])

        gateway.answers = [:]
        clock.advance(by: 61)
        let pass = await uploader(copies, index: index).runPass()
        XCTAssertEqual(pass, .idle)
        XCTAssertEqual(gateway.uploads.map(\.id), [late, late])
    }

    func testADocumentStillOnItsWayIsNotPushedTwice() async {
        let index = AnalyzedAssetStore(directory: directory)
        await index.record(localIdentifier: "local-1", richlyAnalyzed: true, externalId: late)
        gateway.answers = [late: .documentMissing]
        _ = await uploader(FakePhotoCopyLibrary([photo(late)]), index: index).runPass()
        let pushed = await index.wasPushed("local-1", inEpoch: 0)
        XCTAssertTrue(pushed)
    }

    func testAnIndexWrittenWithoutIdsStillReads() async throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data(#"{"local-1":{"richlyAnalyzed":true,"lastPushedEpoch":0}}"#.utf8)
            .write(to: directory.appendingPathComponent("photos-asset-index.json"))
        let index = AnalyzedAssetStore(directory: directory)
        let pushed = await index.wasPushed("local-1", inEpoch: 0)
        let delivered = await index.deliveredExternalIds()
        XCTAssertTrue(pushed)
        XCTAssertTrue(delivered.isEmpty)
    }
}
