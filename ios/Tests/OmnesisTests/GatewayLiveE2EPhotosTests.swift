// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import ImageIO
@testable import Omnesis
import Photos
import UniformTypeIdentifiers
import XCTest

/// The simulator's own photo library, read through PhotoKit, sent to a real
/// gateway and read back. The lane grants the app access to Photos first.
///
/// Photos are added and never deleted: iOS asks the owner before an app
/// deletes one, and nobody is there to answer.
final class GatewayLiveE2EPhotosTests: GatewayLiveE2ECase {
    private static let sourceId = "photos:local"

    /// One picture this suite keeps in the library, found again by its date.
    private struct Fixture {
        let name: String
        let type: UTType
        let taken: Date
        /// How the pixels are stored: the red half on the left, blue on the right.
        let stored: CGSize
        let orientation: CGImagePropertyOrientation
        /// The size of the copy the gateway should end up with.
        let copy: (width: Int, height: Int)
    }

    private static let fixtures = [
        Fixture(
            name: "landscape JPEG",
            type: .jpeg,
            taken: Date(timeIntervalSince1970: 1_700_000_001),
            stored: CGSize(width: 1600, height: 1200),
            orientation: .up,
            copy: (768, 576)
        ),
        Fixture(
            name: "JPEG held upright",
            type: .jpeg,
            taken: Date(timeIntervalSince1970: 1_700_000_002),
            stored: CGSize(width: 1600, height: 1200),
            orientation: .right,
            copy: (576, 768)
        ),
        Fixture(
            name: "HEIC held upright",
            type: .heic,
            taken: Date(timeIntervalSince1970: 1_700_000_003),
            stored: CGSize(width: 1600, height: 1200),
            orientation: .right,
            copy: (576, 768)
        ),
        Fixture(
            name: "small JPEG",
            type: .jpeg,
            taken: Date(timeIntervalSince1970: 1_700_000_004),
            stored: CGSize(width: 400, height: 300),
            orientation: .up,
            copy: (400, 300)
        ),
    ]

    private var directory: URL!

    private var gateway: GatewayClient {
        GatewayClient(baseURL: baseURL, token: token, session: session)
    }

    override func setUp() async throws {
        try await super.setUp()
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }

    override func tearDown() {
        if let directory { try? FileManager.default.removeItem(at: directory) }
        super.tearDown()
    }

    func testTheLibraryReachesTheGatewayAndItsSmallCopiesComeBack() async throws {
        // Asking for a photo without access waits for an answer to a prompt.
        guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
            return XCTFail("the app has no access to Photos: scripts/run-ios-e2e.sh grants it")
        }
        var added: [String: Fixture] = [:]
        for fixture in Self.fixtures {
            try await added[externalId(of: fixture)] = fixture
        }
        XCTAssertEqual(added.count, Self.fixtures.count)

        try await admin.createSource(type: "photos", accountId: "local", deviceId: deviceId)
        let copies = PhotoCopyStore(directory: directory)
        let index = AnalyzedAssetStore(directory: directory)
        try await sendDocuments(index: index, copies: copies)
        let uploader = PhotoCopyUploader(
            scope: .init(deviceId: deviceId, accessEpoch: 0),
            library: PHPhotoCopyLibrary(),
            gateway: gateway,
            assetIndex: index,
            store: copies,
            network: { .unmetered }
        )
        let sent = try await sendCopies(uploader)

        let rows = try await photoDocuments()
        XCTAssertEqual(rows.count, PHAsset.fetchAssets(with: .image, options: nil).count)
        XCTAssertEqual(rows.compactMap(\.preview).count, sent.sent)
        XCTAssertEqual(sent.sent, sent.total)
        for row in rows {
            let preview = try required(row.preview)
            let jpeg = try await picture(preview)
            try assertBarePicture(jpeg, preview, of: row.title)
            guard let fixture = added[row.externalId] else { continue }
            XCTAssertEqual(preview.width, fixture.copy.width, fixture.name)
            XCTAssertEqual(preview.height, fixture.copy.height, fixture.name)
            try assertUpright(jpeg, fixture)
        }
        XCTAssertTrue(Set(added.keys).isSubset(of: rows.map(\.externalId)))

        // Everything is sent, so another pass sends nothing.
        let second = await uploader.runPass()
        XCTAssertEqual(second, .idle)

        // What the app does when a photo leaves the library.
        let gone = try required(rows.first { added[$0.externalId] != nil })
        _ = try await gateway.deleteDocuments(
            providerId: Self.sourceId, sourceId: Self.sourceId, externalIds: [gone.externalId]
        )
        _ = try await eventually("the deleted photo's copy to go") {
            try await self.status(of: gone.preview)
        } until: { $0 == 404 }

        // What the app does when the owner turns small copies off.
        let removed = try await gateway.deleteDocumentPreviews(sourceId: Self.sourceId)
        XCTAssertEqual(removed, sent.sent - 1)
        let left = try await photoDocuments()
        XCTAssertEqual(left.count, rows.count - 1)
        XCTAssertTrue(left.allSatisfy { $0.preview == nil })

        try await removeSourceCompletely(Self.sourceId)
    }

    // MARK: - The app's own steps

    private func sendDocuments(index: AnalyzedAssetStore, copies: PhotoCopyStore) async throws {
        // Reading text needs no network; naming places would.
        let library = PHPhotoLibraryReader(backfillAnalyzers: [OCRAnalyzer()], newTierAnalyzers: [OCRAnalyzer()])
        let source = PhotosSource(library: library, assetIndex: index, gateway: gateway, copies: copies)
        var cursor: SyncCursor?
        for _ in 0 ..< 200 {
            let page = try await source.sync(cursor: cursor)
            if !page.documents.isEmpty {
                let answer = try await gateway.ingestDocuments(page.documents)
                XCTAssertTrue(answer.rejected.isEmpty)
            }
            try await source.didBuffer(page)
            cursor = page.cursor
            if !page.hasMore { return }
        }
        XCTFail("the library walk did not end")
    }

    private func sendCopies(_ uploader: PhotoCopyUploader) async throws -> PhotoCopyTally {
        let tally = LastTally()
        for _ in 0 ..< 20 {
            let result = await uploader.runPass { await tally.set($0) }
            if result == .idle { return await tally.value }
            XCTAssertEqual(result, .more)
        }
        XCTFail("sending the small copies did not end")
        return await tally.value
    }

    private func photoDocuments() async throws -> [RecentDocument] {
        let page = try await search.recentItems(sourceId: Self.sourceId, limit: 100)
        guard case .documents(let documents) = page.content else { return [] }
        return documents
    }

    private func answer(_ preview: DocumentPreview) async throws -> (data: Data, status: Int) {
        var request = try URLRequest(url: required(URL(string: preview.url, relativeTo: baseURL)))
        request.setValue("Bearer \(token ?? "")", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        return try (data, required(response as? HTTPURLResponse).statusCode)
    }

    private func picture(_ preview: DocumentPreview) async throws -> Data {
        let (data, status) = try await answer(preview)
        XCTAssertEqual(status, 200)
        return data
    }

    private func status(of preview: DocumentPreview?) async throws -> Int {
        try await answer(required(preview)).status
    }

    // MARK: - Looking at a copy

    private func assertBarePicture(_ jpeg: Data, _ preview: DocumentPreview, of title: String) throws {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(image.width, preview.width, title)
        XCTAssertEqual(image.height, preview.height, title)
        XCTAssertLessThanOrEqual(max(image.width, image.height), 768, title)
        XCTAssertLessThanOrEqual(jpeg.count, 512 * 1024, title)
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
        XCTAssertNil(properties[kCGImagePropertyGPSDictionary], title)
        XCTAssertNil(properties[kCGImagePropertyOrientation], title)
        XCTAssertNil(jpeg.range(of: Data("Exif\0\0".utf8)), title)
    }

    /// The red half was stored on the left. Held upright, it is on top.
    private func assertUpright(_ jpeg: Data, _ fixture: Fixture) throws {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        let near = CGPoint(x: image.width / 4, y: image.height / 4)
        let far = CGPoint(x: image.width * 3 / 4, y: image.height * 3 / 4)
        let first = try pixel(image, at: near)
        let last = try pixel(image, at: far)
        XCTAssertGreaterThan(first.red, first.blue, fixture.name)
        XCTAssertGreaterThan(last.blue, last.red, fixture.name)
        // The corner that tells a turned picture from an upright one.
        let corner = try pixel(image, at: CGPoint(x: far.x, y: near.y))
        XCTAssertEqual(corner.red > corner.blue, fixture.orientation == .right, fixture.name)
    }

    private func pixel(_ image: CGImage, at point: CGPoint) throws -> (red: UInt8, blue: UInt8) {
        let cropped = try XCTUnwrap(image.cropping(to: CGRect(origin: point, size: CGSize(width: 1, height: 1))))
        var bytes = [UInt8](repeating: 0, count: 4)
        let drawn = try bytes.withUnsafeMutableBytes { buffer -> Bool in
            let context = try XCTUnwrap(CGContext(
                data: buffer.baseAddress,
                width: 1,
                height: 1,
                bitsPerComponent: 8,
                bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ))
            context.draw(cropped, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            return true
        }
        XCTAssertTrue(drawn)
        return (bytes[0], bytes[2])
    }

    // MARK: - The library

    /// The photo's id for the gateway, added to the library unless an earlier run did.
    private func externalId(of fixture: Fixture) async throws -> String {
        if let asset = asset(taken: fixture.taken) { return StableAssetId.resolve(for: asset) }
        let file = try encode(fixture)
        try await PHPhotoLibrary.shared().performChanges {
            let request = PHAssetCreationRequest.forAsset()
            request.addResource(with: .photo, data: file, options: nil)
            request.creationDate = fixture.taken
        }
        return try StableAssetId.resolve(for: XCTUnwrap(asset(taken: fixture.taken), fixture.name))
    }

    private func asset(taken: Date) -> PHAsset? {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "creationDate == %@", taken as NSDate)
        return PHAsset.fetchAssets(with: .image, options: options).firstObject
    }

    private func encode(_ fixture: Fixture) throws -> Data {
        let width = Int(fixture.stored.width)
        let height = Int(fixture.stored.height)
        let context = try XCTUnwrap(CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        context.setFillColor(CGColor(red: 0.9, green: 0.1, blue: 0.1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width / 2, height: height))
        context.setFillColor(CGColor(red: 0.1, green: 0.1, blue: 0.9, alpha: 1))
        context.fill(CGRect(x: width / 2, y: 0, width: width - width / 2, height: height))
        let data = NSMutableData()
        let destination = try XCTUnwrap(
            CGImageDestinationCreateWithData(data, fixture.type.identifier as CFString, 1, nil),
            fixture.name
        )
        let properties: [CFString: Any] = [
            kCGImagePropertyOrientation: fixture.orientation.rawValue,
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 12.5, kCGImagePropertyGPSLatitudeRef: "N",
                kCGImagePropertyGPSLongitude: 45.5, kCGImagePropertyGPSLongitudeRef: "W",
            ],
        ]
        try CGImageDestinationAddImage(destination, XCTUnwrap(context.makeImage()), properties as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination), fixture.name)
        return data as Data
    }
}

private actor LastTally {
    private(set) var value = PhotoCopyTally()

    func set(_ tally: PhotoCopyTally) {
        value = tally
    }
}
