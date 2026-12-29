// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import UniformTypeIdentifiers
import XCTest

final class ShareCaptureTests: XCTestCase {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private let access = ShareAccess(keychain: InMemoryStore())

    private func credential(_ token: String = "test", host: String = "gateway.example.org") throws -> ExtensionGatewayCredential {
        try ExtensionGatewayCredential(
            url: XCTUnwrap(URL(string: "https://\(host)")),
            token: token,
            deviceId: "unit",
            tlsMode: "system"
        )
    }

    override func setUpWithError() throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try access.publish(credential())
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: root)
    }

    func testQRTextOnlyOnImagesAndBoundedByUTF16() throws {
        var item = SharePart(kind: .file, value: "sample.png", source: root, mimeType: "image/png")
        item.qrText = Array(repeating: "example", count: 9)
        XCTAssertThrowsError(try JSONEncoder().encode(item))
        item.qrText = [String(repeating: "🟢", count: 1025)]
        XCTAssertThrowsError(try JSONEncoder().encode(item))
        item.qrText = [" "]
        XCTAssertThrowsError(try JSONEncoder().encode(item))
        item.mimeType = "application/pdf"
        item.value = "sample.pdf"
        let wire = try XCTUnwrap(String(data: JSONEncoder().encode(item), encoding: .utf8))
        XCTAssertFalse(wire.contains("qrText"))
    }

    func testSharedDocumentTitleAndLinkActions() {
        var link = ShareReceipt.Item(kind: "url", name: "example.org", status: "ready", url: "https://example.org/watch", enrich: "off")
        XCTAssertEqual(link.action, .enrich)
        link.enrich = "metadata"
        XCTAssertEqual(link.action, .expand)
        XCTAssertEqual(link.actionDepth, .full)
        link.refreshState = "failed"
        XCTAssertEqual(link.action, .retry)
        XCTAssertEqual(link.actionDepth, .metadata)
        link.enrich = "full"
        link.refreshState = "unchanged"
        XCTAssertEqual(link.action, .refresh)
        XCTAssertEqual(link.stateLabel, "Up to date")
        link.refreshState = "updated"
        XCTAssertEqual(link.stateLabel, "Content updated")
        link.url = "https://example.org/?token=private"
        XCTAssertNil(link.action)
        let file = ShareReceipt.Item(kind: "file", name: "receipt.jpg", status: "ready", documentId: "child", title: "Studio sizes")
        let note = NoteEntry(
            id: "parent",
            day: "2026-01-01",
            capturedAt: "",
            updatedAt: "",
            text: "Shared item",
            surface: "android-share",
            deviceId: nil
        )
        let receipt = ShareReceipt(id: note.id, status: "ready", items: [file])
        XCTAssertEqual(file.displayTitle, "Studio sizes")
        XCTAssertNil(note.annotation(for: receipt))
        XCTAssertEqual(note.annotation(for: nil), "Shared item")
        XCTAssertNotEqual(file.documentId, note.id)
        XCTAssertNil(file.action)
    }

    func testReceiptCarriesTheSmallCopyOfAPictureAndToleratesOneItCannotRead() throws {
        let wire = """
        {"id":"note","status":"ready","items":[
          {"kind":"file","name":"whiteboard.png","status":"ready","preview":{"url":"/documents/one/preview",
           "contentType":"image/jpeg","width":768,"height":576,"capturedAt":"2026-05-02T12:30:00.000Z"}},
          {"kind":"file","name":"plan.png","status":"ready","preview":{"shape":"unknown"}},
          {"kind":"text","name":"Quote","status":"ready"}]}
        """
        let items = try XCTUnwrap(ShareReceipt.verified(Data(wire.utf8), id: "note").items)
        XCTAssertEqual(items.map { $0.preview?.url }, ["/documents/one/preview", nil, nil])
        XCTAssertEqual(items[0].preview?.aspectRatio, 768.0 / 576.0)
    }

    func testMultipleRepresentationsKeepProvenanceAndIndependentSelection() throws {
        let text = "See https://example.org/book?t=83 or https://example.org/art and https://example.org/art"
        var parts = try SharePart.fromText(text)
        XCTAssertEqual(parts.map(\.value), [text, "https://example.org/book?t=83", "https://example.org/art"])
        parts[1].enrich = true
        parts[1].depth = .metadata
        let input = try ShareCapture(annotation: "   ", items: parts)
        let bytes = try JSONEncoder().encode(input)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        XCTAssertNil(json["text"])
        XCTAssertEqual(json["surface"] as? String, "ios-share")
        let items = try XCTUnwrap(json["items"] as? [[String: String]])
        XCTAssertEqual(items[0], ["kind": "text", "text": text])
        XCTAssertEqual(items[1]["enrich"], "metadata")
        XCTAssertEqual(items[2]["enrich"], "off")
    }

    func testRefusesWebAccessForInvalidSchemesAndEmbeddedCredentials() throws {
        for raw in ["file:///private/test", "https://test:secret@example.com", "javascript:alert(1)", "example.com", "ftp://example.com"] {
            XCTAssertNil(SharePart.webLink(raw))
            XCTAssertThrowsError(try JSONEncoder().encode(SharePart(kind: .url, value: raw)))
        }
        XCTAssertEqual(try SharePart.fromText("  https://example.com/a#abc \n").first?.kind, .url)
    }

    func testRejectsTooManyItemsOrOversizedAnnotationAndText() throws {
        let part = SharePart(kind: .text, value: "Quote")
        XCTAssertThrowsError(try ShareCapture(annotation: "", items: []))
        XCTAssertThrowsError(try ShareCapture(annotation: "", items: Array(repeating: part, count: 17)))
        XCTAssertThrowsError(try ShareCapture(annotation: String(repeating: "🌲", count: 4097), items: [part]))
        XCTAssertThrowsError(try SharePart.fromText(String(repeating: "a", count: 65537)))
        XCTAssertThrowsError(try SharePart.fromText("   "))
        XCTAssertThrowsError(try JSONEncoder().encode(SharePart(kind: .file, value: "a", source: root, mimeType: "text/plain\r\nX: bad")))
    }

    func testBinaryMultipartIndicesAndRetryIdentity() async throws {
        let url = root.appendingPathComponent("private-local-path")
        let bytes = Data("%PDF-".utf8) + Data([0, 255, 33, 13, 10])
        try bytes.write(to: url)
        let file = SharePart(kind: .file, value: "unsafe\"/name.pdf\r\n", source: url, mimeType: "application/pdf")
        let capture = try ShareCapture(annotation: "Test annotation", items: [SharePart(kind: .text, value: "Quote"), file])
        let outbox = try ShareOutbox(root: root)
        let owner = try XCTUnwrap(credential().shareOwner)
        let entry = try outbox.enqueue(capture, owner: owner)
        try FileManager.default.removeItem(at: url)
        let archive = try Data(contentsOf: outbox.body(for: entry))
        let body = try XCTUnwrap(String(data: archive, encoding: .isoLatin1))
        XCTAssertTrue(body.contains("name=\"item1\"; filename=\"item1\"\r\nContent-Type: application/pdf\r\n\r\n"))
        XCTAssertFalse(body.contains("private-local-path"))
        XCTAssertTrue(body.contains("unsafe__name.pdf__"))
        XCTAssertTrue(body.hasSuffix("\r\n--\(entry.boundary)--\r\n"))
        XCTAssertNotNil(archive.range(of: bytes))
        let failing = ShareTransport(access: access) { _, _ in throw URLError(.timedOut) }
        do {
            try await failing.deliver(entry, in: outbox)
            XCTFail("A timeout must not acknowledge the share")
        } catch is URLError {}
        try access.publish(credential("rotated"))
        let delivery = ShareTransport(access: access) { request, file in
            XCTAssertEqual(request.url?.path, "/notes/share")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer rotated")
            XCTAssertEqual(try Data(contentsOf: XCTUnwrap(file)), archive)
            return try Self.response(request, id: capture.id)
        }
        try await delivery.deliver(entry, in: outbox)
        try outbox.update(entry, refusal: 403)
        let recovered = try ShareOutbox(root: root).list(for: owner)
        XCTAssertEqual(recovered.first?.status, "pending")
        XCTAssertFalse(FileManager.default.fileExists(atPath: outbox.body(for: entry).path))
        XCTAssertNil(recovered.first?.refusal)
    }

    func testPreAndPostRequestPairingFence() async throws {
        let owner = try XCTUnwrap(credential().shareOwner)
        let other = try credential(host: "other.example.org")
        let outbox = try ShareOutbox(root: root)
        let capture = try ShareCapture(annotation: "", items: SharePart.fromText("https://example.org"))
        let entry = try outbox.enqueue(capture, owner: owner)
        let replace = ShareTransport(access: access) { [access] request, _ in
            try access.publish(other)
            return try Self.response(request, id: entry.id)
        }
        let next = ShareTransport(access: access) { _, _ in
            XCTFail("Wrong pairing must not receive the request")
            throw ShareError.ownerChanged
        }
        for transport in [replace, next] {
            do {
                try await transport.deliver(entry, in: outbox)
                XCTFail("A changed pairing cannot acknowledge a prior upload")
            } catch ShareError.ownerChanged {}
        }
        XCTAssertTrue(try outbox.list(for: XCTUnwrap(other.shareOwner)).isEmpty)
        XCTAssertEqual(try outbox.list(for: owner), [entry])
    }

    func testDuplicateAndInvalidAcknowledgementsPreserveBodyUntilExpiry() async throws {
        let owner = try XCTUnwrap(credential().shareOwner)
        let outbox = try ShareOutbox(root: root)
        let capture = try ShareCapture(annotation: "", items: SharePart.fromText("A quotation"))
        let entry = try outbox.enqueue(capture, owner: owner)
        XCTAssertThrowsError(try outbox.enqueue(capture, owner: owner))
        let transport = ShareTransport(access: access) { request, _ in try Self.response(request, id: UUID().uuidString) }
        do {
            try await transport.deliver(entry, in: outbox)
            XCTFail("Wrong ID")
        } catch ShareError.invalidResponse {}
        XCTAssertTrue(FileManager.default.fileExists(atPath: outbox.body(for: entry).path))
        XCTAssertTrue(try outbox.list(for: owner, now: entry.created.addingTimeInterval(ShareOutbox.lifetime)).isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: outbox.body(for: entry).path))
        XCTAssertThrowsError(try outbox.update(entry, refusal: 401))
    }

    /// The share sheet learns from the app whether this gateway keeps small copies.
    func testSmallCopiesAreKnownForThisPairingOnly() throws {
        XCTAssertFalse(access.keepsSmallCopies())
        try access.record(imageUnderstanding: true)
        XCTAssertTrue(access.keepsSmallCopies())
        try access.publish(credential(host: "other.example.org"))
        XCTAssertFalse(access.keepsSmallCopies(), "another gateway has not said so")
        try access.record(imageUnderstanding: true)
        XCTAssertTrue(access.keepsSmallCopies())
        try access.record(imageUnderstanding: false)
        XCTAssertFalse(access.keepsSmallCopies())
        try access.publish(nil)
        XCTAssertThrowsError(try access.record(imageUnderstanding: true))
        XCTAssertFalse(access.keepsSmallCopies())
    }

    func testDowngradedPairingClearsShareAccess() throws {
        let url = try credential().url
        func pairing(_ scopes: [String]) -> Pairing {
            Pairing(
                url: url,
                token: "example",
                accountId: "local",
                deviceId: "demo",
                gatewayName: "Example",
                scopes: scopes,
                tlsMode: .system
            )
        }
        XCTAssertNotNil(pairing([]).shareCredential)
        try access.publish(pairing(["admin"]).shareCredential)
        XCTAssertEqual(try access.read().deviceId, "demo")
        try access.publish(pairing(["read"]).shareCredential)
        XCTAssertThrowsError(try access.read())
    }

    func testFullQueueDoesNotBlockAnotherPairing() throws {
        let outbox = try ShareOutbox(root: root)
        let first = try XCTUnwrap(credential().shareOwner)
        let second = try XCTUnwrap(credential(host: "second.example.org").shareOwner)
        func capture() throws -> ShareCapture {
            try ShareCapture(annotation: "", items: SharePart.fromText("Quote"))
        }
        for _ in 0 ..< ShareOutbox.maxPending {
            _ = try outbox.enqueue(capture(), owner: first)
        }
        XCTAssertThrowsError(try outbox.enqueue(capture(), owner: first)) { error in
            XCTAssertEqual(error as? ShareError, .full)
        }
        let next = try outbox.enqueue(capture(), owner: second)
        XCTAssertEqual(try outbox.list(for: second), [next])
        XCTAssertEqual(try outbox.list(for: first).count, ShareOutbox.maxPending)
    }

    func testNeverPublishesInsecureOrInvalidPairing() throws {
        let url = try XCTUnwrap(URL(string: "http://example.org"))
        try access.publish(.init(url: url, token: "test", deviceId: "unit", tlsMode: "system"))
        XCTAssertThrowsError(try access.read())
        try access.publish(.init(url: credential().url, token: "test", deviceId: "unit", tlsMode: "pinned-leaf"))
        XCTAssertThrowsError(try access.read())
        try access.save(SharePreferences(policy: .never, depth: .metadata))
        try access.publish(credential())
        try access.publish(nil)
        XCTAssertThrowsError(try access.read())
        XCTAssertEqual(try access.preferences().policy, .never)
    }

    private static func response(_ request: URLRequest, id: String) throws -> (Data, URLResponse) {
        let response = try XCTUnwrap(HTTPURLResponse(
            url: XCTUnwrap(request.url),
            statusCode: 202,
            httpVersion: nil,
            headerFields: nil
        ))
        return (Data("{\"id\":\"\(id)\",\"status\":\"pending\"}".utf8), response)
    }
}

extension ShareCaptureTests {
    func testContactCardFieldsAreIndividuallyOptedIn() throws {
        let source = root.appendingPathComponent("test.vcf")
        let vcard = """
        BEGIN:VCARD
        VERSION:3.0
        N:Example;Taylor;;;
        FN:Taylor Example
        EMAIL:taylor@example.com
        TEL:+15550100000
        NOTE:Omit private notes
        END:VCARD
        """
        try Data(vcard.utf8).write(to: source)
        var item = try XCTUnwrap(ShareContactField.read(source).first)
        XCTAssertEqual(item.selectedText, "Taylor Example")
        XCTAssertEqual(item.fields.count, 3)
        let index = try XCTUnwrap(item.fields.firstIndex { $0.value.contains("@") })
        item.fields[index].selected = true
        let wire = try XCTUnwrap(String(data: JSONEncoder().encode(item), encoding: .utf8))
        XCTAssertTrue(wire.contains("taylor@example.com"))
        XCTAssertFalse(wire.contains("555"))
        XCTAssertFalse(wire.contains("Omit private notes"))
    }

    func testSensitiveLinkOverridesSiteRulesAndSenderOptions() throws {
        let rules = SharePreferences(policy: .never, rules: ["example.org": .always])
        var item = SharePart(kind: .url, value: "https://example.org/course")
        XCTAssertEqual(rules.policy(for: item), .always)
        item.enrich = true
        item.value = "https://example.org/p?%74oken=private"
        XCTAssertEqual(rules.policy(for: item), .never)
        let wire = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(item)) as? [String: String])
        XCTAssertEqual(wire["enrich"], "off")
        item.offsetSeconds = 604_801
        XCTAssertThrowsError(try JSONEncoder().encode(item))
    }

    func testAppendHasStableOperationIdAndUsesParentForAllFollowupRequests() async throws {
        let owner = try XCTUnwrap(credential().shareOwner)
        let outbox = try ShareOutbox(root: root)
        let parent = UUID().uuidString
        let capture = try ShareCapture(appendTo: parent, annotation: "", items: SharePart.fromText("https://example.org"))
        let entry = try outbox.enqueue(capture, owner: owner)
        XCTAssertNotEqual(entry.id, parent)
        let delivery = ShareTransport(access: access) { request, file in
            if file == nil {
                XCTAssertTrue(try XCTUnwrap(request.url).path.hasPrefix("/notes/share/" + parent))
            }
            return try Self.response(request, id: parent)
        }
        try await delivery.deliver(entry, in: outbox)
        let receipt = try await delivery.receipt(entry)
        XCTAssertEqual(receipt.id, parent)
        let preview = ShareTransport(access: access) { request, _ in
            XCTAssertEqual(request.url?.query, "summary=1")
            return try Self.response(request, id: parent)
        }
        _ = try await preview.receipt(entry, summary: true)
        try await delivery.enrich(entry, index: 0, depth: .full)
        XCTAssertEqual(try outbox.list(for: owner).first?.pending, false)
    }

    func testRefusedAppendCanBeExplicitlyRetriedAsANewNoteWithoutDuplicatingFiles() async throws {
        let owner = try XCTUnwrap(credential().shareOwner)
        let outbox = try ShareOutbox(root: root)
        let parent = UUID().uuidString
        let file = root.appendingPathComponent("example.pdf")
        let pdf = Data("%PDF-1.7".utf8) + Data([0, 255, 33, 13, 10])
        try pdf.write(to: file)
        let attachment = SharePart(kind: .file, value: "Example.pdf", source: file, mimeType: "application/pdf")
        let capture = try ShareCapture(appendTo: parent, annotation: "New light", items: [attachment])
        let initial = try outbox.enqueue(capture, owner: owner)
        try FileManager.default.removeItem(at: file)
        XCTAssertThrowsError(try outbox.saveAsNew(initial))
        try outbox.update(initial, refusal: 409)
        let conflict = try XCTUnwrap(outbox.list(for: owner).first)
        XCTAssertTrue(conflict.canSaveAsNew)
        let next = try outbox.saveAsNew(conflict)
        XCTAssertThrowsError(try outbox.saveAsNew(conflict))
        XCTAssertEqual(next.id, initial.id)
        XCTAssertNil(next.appendTo)
        XCTAssertFalse(next.canSaveAsNew)
        XCTAssertFalse(FileManager.default.fileExists(atPath: outbox.body(for: initial).path))
        try outbox.update(initial, refusal: 409)
        XCTAssertEqual(try outbox.list(for: owner), [next])
        let delivery = ShareTransport(access: access) { request, file in
            let bytes = try Data(contentsOf: XCTUnwrap(file))
            XCTAssertNotNil(bytes.range(of: pdf))
            XCTAssertNotNil(bytes.range(of: Data("New light".utf8)))
            XCTAssertNotNil(bytes.range(of: Data(initial.id.utf8)))
            XCTAssertNil(bytes.range(of: Data("appendTo".utf8)))
            XCTAssertNil(bytes.range(of: Data(parent.utf8)))
            return try Self.response(request, id: initial.id)
        }
        try await delivery.deliver(next, in: outbox)
        XCTAssertFalse(FileManager.default.fileExists(atPath: outbox.body(for: next).path))
    }

    func testFilesAreCopiedBeforeTemporaryProviderDisappears() throws {
        let source = root.appendingPathComponent("Source.pdf")
        let destination = root.appendingPathComponent("Stored")
        let bytes = Data("%PDF-test".utf8)
        try bytes.write(to: source)
        let part = try ShareProviderLoader.stage(source, suggested: "Export", type: .pdf, to: destination, budget: bytes.count)
        XCTAssertEqual(part.mimeType, "application/pdf")
        XCTAssertEqual(part.value, "Export.pdf")
        XCTAssertThrowsError(try ShareProviderLoader.size(source, budget: 1))
        try FileManager.default.removeItem(at: source)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(part.source)), bytes)
        let link = root.appendingPathComponent("Symlink")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: destination)
        XCTAssertThrowsError(try ShareProviderLoader.size(link, budget: bytes.count))
    }

    func testLocalPreviewsAreBoundedAndPrivateFieldsStayOutOfTheSummary() throws {
        let file = root.appendingPathComponent("Preview")
        func preview(_ text: String, _ mime: String) throws -> SharePreviewDetails {
            try Data(text.utf8).write(to: file)
            return SharePreviewDetails.read(file, mime: mime, size: text.utf8.count)
        }
        let headers = try preview("Color,Size\nRed,Large", "text/csv")
        XCTAssertEqual(headers.summary, "Color,Size")
        let calendar = try preview("SUMMARY:Open house\r\nDTSTART;VALUE=DATE:20261126\r\nDESCRIPTION:Notes", "text/calendar")
        XCTAssertEqual(calendar.summary, "Open house\n20261126")
        let warning = try preview("Color,Size\napi_key=sample", "text/csv")
        XCTAssertTrue(warning.privateContent)
        XCTAssertNil(warning.summary)
        XCTAssertTrue(SharePreviewDetails.sensitive("PRIVATE KEY"))
        XCTAssertFalse(SharePreviewDetails.sensitive("Open house"))
        let part = SharePart(kind: .file, value: "File.csv", source: file, mimeType: "text/csv", details: headers)
        let json = try XCTUnwrap(String(data: JSONEncoder().encode(part), encoding: .utf8))
        XCTAssertFalse(json.contains("Color"))
    }

    func testStartMarkersAcceptSecondsAndUnitOffsetsWithoutRewritingTheLink() {
        XCTAssertEqual(SharePreviewDetails.startTime("https://example.org/?t=83"), 83)
        XCTAssertEqual(SharePreviewDetails.startTime("https://example.org/?start=1h2m3s"), 3723)
        XCTAssertEqual(SharePreviewDetails.startTime("https://example.org/#t=50s"), 50)
        XCTAssertEqual(SharePreviewDetails.marker(83), "1:23")
        for invalid in ["", "-1", "999999999999999999999", "604801", "1m30", "2x"] {
            XCTAssertNil(SharePreviewDetails.startTime("https://example.org/?t=" + invalid))
        }
    }

    func testRealFileProviderCopiesThePDFAndPreservesSiblingItems() async throws {
        let supplied = root.appendingPathComponent("Original.pdf")
        let bytes = Data("%PDF-synthetic".utf8)
        try bytes.write(to: supplied)
        let pdf = NSItemProvider()
        pdf.suggestedName = "Instructions.pdf"
        pdf.registerFileRepresentation(forTypeIdentifier: UTType.pdf.identifier, fileOptions: [], visibility: .all) { finish in
            finish(supplied, false, nil)
            return nil
        }
        let input = NSExtensionItem()
        input.attachments = [NSItemProvider(object: NSString(string: "Quotation")), pdf]
        let selection = try await ShareProviderLoader(folder: root).read([input])
        XCTAssertEqual(selection.skipped, 0)
        XCTAssertEqual(selection.parts.map(\.kind), [.text, .file])
        let part = try XCTUnwrap(selection.parts.last)
        XCTAssertEqual(part.value, "Instructions.pdf")
        XCTAssertEqual(part.mimeType, "application/pdf")
        try? FileManager.default.removeItem(at: supplied)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(part.source)), bytes)
    }

    func testPlainTextProviderAndItsAttributedCopyYieldOneLinkWithoutWarning() async throws {
        let value = "https://example.invalid/simulator-share"
        let input = NSExtensionItem()
        let provider = NSItemProvider(item: value as NSString, typeIdentifier: UTType.plainText.identifier)
        input.attachments = [provider]
        input.attributedContentText = NSAttributedString(string: value)
        let selection = try await ShareProviderLoader(folder: root).read([input])
        XCTAssertEqual(selection.skipped, 0)
        XCTAssertEqual(selection.parts.map(\.kind), [.url])
        XCTAssertEqual(selection.parts.first?.value, value)
    }

    func testRealProvidersPreserveLinkAndTextOrderOnce() async throws {
        let input = NSExtensionItem()
        let link = try XCTUnwrap(NSURL(string: "https://example.org/watch?t=83"))
        input.attachments = [
            NSItemProvider(object: link),
            NSItemProvider(object: NSString(string: "A quotation")),
            NSItemProvider(object: link),
        ]
        let loader = ShareProviderLoader(folder: root)
        input.attributedContentText = NSAttributedString(string: "Extra context")
        let selection = try await loader.read([input])
        XCTAssertEqual(selection.skipped, 0)
        XCTAssertEqual(selection.parts.map(\.kind), [.url, .text, .text])
        XCTAssertEqual(selection.parts.map(\.value), ["https://example.org/watch?t=83", "A quotation", "Extra context"])
    }

    func testMultiFileLimitRejectsWithoutPublishingPartialRows() throws {
        let source = root.appendingPathComponent("Large")
        try Data().write(to: source)
        let handle = try FileHandle(forWritingTo: source)
        defer { try? handle.close() }
        try handle.truncate(atOffset: UInt64(ShareCapture.maxBytes / 2 + 1))
        let part = SharePart(kind: .file, value: "File.pdf", source: source, mimeType: "application/pdf")
        let capture = try ShareCapture(annotation: "Test limit", items: [part, part])
        let owner = try XCTUnwrap(credential().shareOwner)
        let outbox = try ShareOutbox(root: root)
        XCTAssertThrowsError(try outbox.enqueue(capture, owner: owner)) { error in
            XCTAssertEqual(error as? ShareError, .tooLarge)
        }
        XCTAssertTrue(try outbox.list(for: owner).isEmpty)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.path), ["Large"])
    }
}
