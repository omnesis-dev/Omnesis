// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import UIKit
import UniformTypeIdentifiers
import XCTest

/// The live wrapper uses an isolated simulator bundle identity. The sender UI
/// suite runs afterwards, using the very same installed extension and gateway.
final class GatewayLiveE2EShareTests: GatewayLiveE2ECase {
    private func shareAccess() throws -> ShareAccess {
        struct Config: Decodable { let tlsFingerprint: String }
        let config = try JSONDecoder().decode(Config.self, from: Data(contentsOf: URL(fileURLWithPath: "/tmp/omnesis-ios-e2e-config.json")))
        guard Bundle.main.bundleIdentifier == "dev.omnesis.sharefixture", baseURL.host == "localhost" else {
            throw ShareError.unavailable
        }
        let access = try XCTUnwrap(ShareAccess.current)
        let authority = ExtensionGatewayCredential(
            url: baseURL, token: token, deviceId: deviceId, tlsMode: "pinned-leaf", fingerprint: config.tlsFingerprint
        )
        try access.publish(authority)
        try access.save(SharePreferences())
        XCTAssertEqual(try access.read().deviceId, deviceId)
        return access
    }

    @MainActor
    func testSharedProvidersReachSearchAndDiscardImagePixels() async throws {
        let access = try shareAccess()
        let owner = try XCTUnwrap(access.read().shareOwner)
        let outbox = try ShareAccess.outbox()
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let input = NSExtensionItem()
        let photo = NSItemProvider()
        let image = UIGraphicsImageRenderer(size: CGSize(width: 80, height: 60)).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 80, height: 60))
        }
        let bytes = try XCTUnwrap(image.pngData())
        photo.suggestedName = "diagram.png"
        photo.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { reply in
            reply(bytes, nil)
            return nil
        }
        let link = try XCTUnwrap(URL(string: "https://example.invalid/paint"))
        let word = "Watercolouratlas"
        input.attachments = [
            NSItemProvider(object: link as NSURL),
            NSItemProvider(object: word as NSString),
            photo,
        ]
        let selection = try await ShareProviderLoader(folder: folder).read([input])
        XCTAssertEqual(selection.skipped, 0)
        guard selection.parts.map(\.kind) == [.url, .text, .file] else { return XCTFail("Missing shared items") }
        let draft = ShareDraft()
        draft.install(selection, preferences: try access.preferences())
        XCTAssertTrue(draft.parts[0].enrich)
        draft.parts[0].enrich = false
        draft.annotation = "Choose colours for the atlas"
        XCTAssertTrue(draft.canSave)
        let photoPart = try ShareImageEditor.cleaned(draft.parts[2])
        draft.parts[2] = photoPart
        let capture = try ShareCapture(annotation: draft.annotation, items: draft.parts)
        let entry = try outbox.enqueue(capture, owner: owner)
        let transport = ShareTransport(access: access)
        try await transport.deliver(entry, in: outbox)
        XCTAssertFalse(FileManager.default.fileExists(atPath: outbox.body(for: entry).path))
        let receipt = try await eventually("the shared items to finish") {
            try await transport.receipt(entry)
        } until: { $0.status != "pending" }
        let items = try XCTUnwrap(receipt.items)
        XCTAssertEqual(items.map(\.kind), ["url", "text", "file"])
        XCTAssertEqual(items.first?.url, link.absoluteString)
        XCTAssertEqual(items.first?.status, "ready")
        XCTAssertEqual(items.last?.mimeType, "image/jpeg")
        XCTAssertEqual(items.last?.hasOriginal, false)
        do {
            _ = try await transport.original(entry, index: 2)
            XCTFail("The gateway returned discarded pixels")
        } catch ShareError.rejected(404) {}
        let notes = NotesClient(baseURL: baseURL, token: token, session: session)
        let history = try await notes.history()
        XCTAssertEqual(history.entries.first { $0.id == capture.id }?.text, draft.annotation)
        _ = try await eventually("the shared text to appear in search") {
            try await self.search.search(text: word).results
        } until: { hits in hits.contains { $0.chunkText.contains(word) } }
        try await notes.deleteNote(id: capture.id)
    }

    func testUnsupportedShareProvidersLeaveNoPendingBody() async throws {
        let access = try shareAccess()
        let owner = try XCTUnwrap(access.read().shareOwner)
        let outbox = try ShareAccess.outbox()
        let before = try outbox.list(for: owner)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        for type in [UTType.movie, .rawImage, .zip] {
            let input = NSExtensionItem()
            let provider = NSItemProvider()
            provider.registerDataRepresentation(forTypeIdentifier: type.identifier, visibility: .all) { reply in
                reply(Data("Unsupported".utf8), nil)
                return nil
            }
            input.attachments = [provider]
            do {
                _ = try await ShareProviderLoader(folder: folder).read([input])
                XCTFail("Accepted unsupported provider \(type)")
            } catch ShareError.unsupported {}
        }
        XCTAssertEqual(try outbox.list(for: owner), before)
    }
}
