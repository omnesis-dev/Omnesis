// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import UniformTypeIdentifiers
import XCTest

final class ShareFilePolicyTests: XCTestCase {
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    override func setUpWithError() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: folder)
    }

    private func check(_ data: Data, _ mime: String, _ name: String = "Shared") throws {
        let file = folder.appendingPathComponent("Input")
        try data.write(to: file)
        try ShareFilePolicy.validate(file, mime: mime, name: name)
    }

    func testTypeAndExtensionDenialsAreIndependentOfContent() throws {
        for type: UTType in [.movie, .video, .rawImage, .zip, .data, .executable, .directory] {
            XCTAssertNil(ShareProviderLoader.mime(for: type))
        }
        for suffix in ["mov", "MP4", "webm", "DNG", "nef", "ARW", "cr3", "Zip"] {
            XCTAssertThrowsError(try check(Data("text".utf8), "text/plain", "Hidden." + suffix))
        }
        XCTAssertEqual(ShareProviderLoader.mime(for: .swiftSource), "text/plain")
        XCTAssertEqual(ShareProviderLoader.mime(for: .vCard), "text/vcard")
        XCTAssertEqual(ShareProviderLoader.mime(for: .pdf), "application/pdf")
        XCTAssertEqual(ShareProviderLoader.mime(for: .html), "text/html")
        XCTAssertEqual(ShareProviderLoader.mime(for: .png), "image/png")
        XCTAssertEqual(try SharePart.fromText("https://example.com/movie.mp4").first?.kind, .url)
    }

    func testMismatchedBinariesAndArbitraryArchivesNeverBecomeAttachments() throws {
        let movie = Data([0, 0, 0, 20]) + Data("ftypisom soun vide".utf8)
        let zip = Data([0x50, 0x4B, 3, 4]) + Data("other.bin".utf8) + Data([0x50, 0x4B, 5, 6])
        let raw = Data("FUJIFILMCCD-RAW ".utf8) + Data([0, 0, 1, 2])
        for binary in [movie, zip, raw] {
            for mime in ShareFilePolicy.accepted {
                XCTAssertThrowsError(try check(binary, mime), "Unexpectedly accepted \(mime)")
            }
        }
        XCTAssertThrowsError(try check(Data([255, 254, 253]), "text/plain"))
        XCTAssertThrowsError(try check(Data("OggS theora OpusHead".utf8), "audio/ogg"))
        XCTAssertThrowsError(try check(Data("RIFF----AVI ".utf8), "audio/wav"))
    }

    func testSupportedFilesAndTextBoundary() throws {
        let text = String(repeating: "a", count: 65535) + "🙂"
        for mime in ["text/plain", "text/html", "text/csv", "text/calendar", "text/markdown", "message/rfc822", "application/json"] {
            try check(Data(text.utf8), mime)
        }
        try check(Data("%PDF-1.7".utf8), "application/pdf")
        try check(Data("RIFF----WAVE".utf8), "audio/wav")
        try check(Data("fLaC".utf8), "audio/flac")
        try check(Data([0, 0, 0, 20]) + Data("ftypM4A  soun".utf8), "audio/mp4")
        try check(Data("const size = 42;".utf8), "text/plain", "module.ts")
        XCTAssertThrowsError(try check(Data([0x47, 0x40, 0, 1]), "text/plain", "stream.ts"))
        XCTAssertThrowsError(try check(Data("RIFF----AVI ".utf8), "text/plain", "export.txt"))
        let names = Data("[Content_Types].xml word/document.xml".utf8)
        let package = Data([0x50, 0x4B, 3, 4]) + names + Data([0x50, 0x4B, 5, 6])
        try check(package, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        XCTAssertThrowsError(try check(package, "application/vnd.apple.pkpass"))
    }

    func testMixedBatchWarnsAboutUnsupportedProvidersWithoutLosingSupportedItems() async throws {
        let input = NSExtensionItem()
        let blocked = NSItemProvider(object: NSString(string: "Ignore alternative representation"))
        blocked.registerDataRepresentation(forTypeIdentifier: UTType.movie.identifier, visibility: .all) { _ in
            XCTFail("Blocked payload must not load")
            return nil
        }
        input.attachments = [blocked, NSItemProvider(object: NSString(string: "Keep this"))]
        let result = try await ShareProviderLoader(folder: folder).read([input])
        XCTAssertEqual(result.skipped, 1)
        XCTAssertEqual(result.parts.map(\.value), ["Keep this"])
    }

    func testRetentionNeverLeavesThePhoneForImagesAndCardsRequireFieldSelection() throws {
        let file = folder.appendingPathComponent("example")
        for mime in ShareFilePolicy.images {
            let part = SharePart(kind: .file, value: "Photo", source: file, mimeType: mime, keepOriginal: true)
            let encoded = try JSONEncoder().encode(part)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
            XCTAssertEqual(json["keepOriginal"] as? Bool, false)
        }
        let card = SharePart(kind: .file, value: "Card", source: file, mimeType: "text/vcard")
        XCTAssertThrowsError(try JSONEncoder().encode(card))
    }

    func testLegacyQueueCannotReplayUnderNewFilePolicy() async throws {
        let owner = try XCTUnwrap(NotePairingOwner(baseURL: XCTUnwrap(URL(string: "https://example.org")), deviceId: "owner"))
        let outbox = try ShareOutbox(root: folder)
        let share = try ShareCapture(annotation: "", items: SharePart.fromText("Text"))
        let entry = try outbox.enqueue(share, owner: owner)
        let path = folder.appendingPathComponent(entry.id).appendingPathComponent("entry.json")
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
        json.removeValue(forKey: "filePolicy")
        try JSONSerialization.data(withJSONObject: json).write(to: path)
        let old = try XCTUnwrap(outbox.list(for: owner).first)
        XCTAssertNil(old.filePolicy)
        let transport = ShareTransport(access: ShareAccess(keychain: InMemoryStore())) { _, _ in
            XCTFail("Old bodies must not upload")
            throw ShareError.unavailable
        }
        do {
            try await transport.deliver(old, in: outbox)
            XCTFail("The old queue item should need replacement")
        } catch ShareError.rejected(415) {}
        XCTAssertEqual(try outbox.list(for: owner).first?.refusal, 415)
    }
}
