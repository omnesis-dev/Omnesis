// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CoreImage
import ImageIO
@testable import Omnesis
import UIKit
import XCTest

extension ShareCaptureTests {
    @MainActor
    func testComposerRequiresDecisionsBeforeSharing() {
        let draft = ShareDraft()
        let link = SharePart(kind: .url, value: "https://example.com/demo")
        let recording = SharePart(kind: .file, value: "recording.m4a", mimeType: "audio/mp4")
        draft.install(.init(parts: [link, recording]), preferences: .init(policy: .ask))
        XCTAssertFalse(draft.canSave)
        draft.ask.remove(link.id)
        XCTAssertFalse(draft.canSave)
        draft.parts[1].transcribe = true
        XCTAssertTrue(draft.canSave)
        draft.phase = .saving
        XCTAssertFalse(draft.canSave)
        draft.install(.init(parts: [link]), preferences: .init(policy: .never))
        XCTAssertFalse(draft.parts[0].enrich)
        draft.install(.init(parts: [link]), preferences: .init(policy: .always))
        XCTAssertTrue(draft.parts[0].enrich)
        let timedLink = SharePart(kind: .url, value: "https://example.com/?start=60")
        let excerpt = SharePart(kind: .text, value: "")
        draft.install(.init(parts: [timedLink, excerpt]), preferences: .init(policy: .always))
        XCTAssertEqual(draft.parts.map(\.id), [timedLink.id, excerpt.id])
        XCTAssertEqual(draft.parts.first?.offsetSeconds, 60)
        XCTAssertFalse(draft.canSave)
        draft.parts[draft.parts.count - 1].value = "Shared text"
        XCTAssertTrue(draft.canSave)
    }

    @MainActor
    func testDomainChoicesPersistOnlyForKeptLinksAndRespectSensitiveURLs() {
        let draft = ShareDraft()
        let first = SharePart(kind: .url, value: "https://example.org/one")
        let second = SharePart(kind: .url, value: "https://example.org/two")
        let secret = SharePart(kind: .url, value: "https://example.org/?token=private")
        draft.install(.init(parts: [first, second, secret]), preferences: .init())
        XCTAssertEqual(draft.parts[0].depth, .full)
        XCTAssertTrue(draft.parts[0].enrich)
        XCTAssertTrue(draft.rememberedChoices.isEmpty)
        draft.choose(.off, id: second.id)
        draft.choose(.metadata, id: first.id)
        draft.choose(.full, id: secret.id)
        XCTAssertFalse(draft.parts[2].enrich)
        var preferences = SharePreferences()
        preferences.remember(draft.rememberedChoices)
        XCTAssertEqual(preferences.depths?["example.org"], .metadata)
        draft.parts.removeFirst()
        preferences.remember(draft.rememberedChoices)
        draft.install(.init(parts: [first]), preferences: preferences)
        XCTAssertFalse(draft.parts[0].enrich)
        draft.choose(.full, id: first.id)
        preferences.remember(draft.rememberedChoices)
        draft.install(.init(parts: [second]), preferences: preferences)
        XCTAssertTrue(draft.parts[0].enrich)
        XCTAssertEqual(draft.parts[0].depth, .full)
    }

    @MainActor
    func testQRIsCapturedAutomaticallyAsInertText() throws {
        let link = "https://example.org/qr"
        let filter = try XCTUnwrap(CIFilter(name: "CIQRCodeGenerator"))
        filter.setValue(Data(link.utf8), forKey: "inputMessage")
        let code = try XCTUnwrap(filter.outputImage).transformed(by: CGAffineTransform(scaleX: 12, y: 12))
        let output = code.composited(over: CIImage(color: .white).cropped(to: code.extent.insetBy(dx: -60, dy: -60)))
        let bitmap = try XCTUnwrap(CIContext().createCGImage(output, from: output.extent))
        let source = root.appendingPathComponent("sample.png")
        try XCTUnwrap(UIImage(cgImage: bitmap).pngData()).write(to: source)
        let image = try ShareImage.cleaned(SharePart(kind: .file, value: "sample.png", source: source, mimeType: "image/png"))
        XCTAssertEqual(image.qrText, [link])
        let wire = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(image)) as? [String: Any])
        XCTAssertEqual(wire["qrText"] as? [String], [link])
        XCTAssertNil(wire["url"])
        XCTAssertNil(wire["enrich"])
        XCTAssertEqual(wire["keepOriginal"] as? Bool, false)
    }

    @MainActor
    func testImageForOCRDropsOriginalMetadata() throws {
        let source = root.appendingPathComponent("photo.jpg")
        let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(source as CFURL, "public.jpeg" as CFString, 1, nil))
        let image = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { _ in }
        let marker = "private-image-description"
        let metadata = [kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFImageDescription: marker]]
        try CGImageDestinationAddImage(destination, XCTUnwrap(image.cgImage), metadata as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        XCTAssertNotNil(try Data(contentsOf: source).range(of: Data(marker.utf8)))
        let part = SharePart(kind: .file, value: "photo.jpg", source: source, mimeType: "image/jpeg")
        let sanitized = try XCTUnwrap(ShareImage.cleaned(part).source)
        XCTAssertNil(try Data(contentsOf: sanitized).range(of: Data(marker.utf8)))
    }
}
