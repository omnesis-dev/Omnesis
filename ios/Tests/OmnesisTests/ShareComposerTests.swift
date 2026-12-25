// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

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
        draft.add(SharePart(kind: .url, value: "https://example.com/?start=60"))
        XCTAssertEqual(draft.parts.last?.offsetSeconds, 60)
        draft.add(SharePart(kind: .text, value: ""))
        XCTAssertFalse(draft.canSave)
        draft.parts[draft.parts.count - 1].value = "Added quotation"
        XCTAssertTrue(draft.canSave)
    }

    @MainActor
    func testPhotoRedactionPreservesFrameAndPermanentlyMasksSelectedPixels() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 100), format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 200, height: 100))
        }
        let source = root.appendingPathComponent("photo.png")
        try XCTUnwrap(image.pngData()).write(to: source)
        let part = SharePart(kind: .file, value: "photo.png", source: source, mimeType: "image/png")
        let original = try XCTUnwrap(ShareImageEditor.thumbnail(source, maxSize: 200))
        let rotated = try XCTUnwrap(ShareImageEditor.thumbnail(source, maxSize: 200, turns: 1))
        XCTAssertEqual(rotated.size.width, original.size.height)
        XCTAssertEqual(rotated.size.height, original.size.width)
        let mask = CGRect(x: 0, y: 0, width: 1, height: 0.5)
        let changed = try ShareImageEditor.cleaned(part, mask: mask, turns: 1)
        let file = try XCTUnwrap(changed.source)
        XCTAssertNotEqual(file, source)
        XCTAssertEqual(changed.mimeType, "image/jpeg")
        let pixels = try XCTUnwrap(UIImage(contentsOfFile: file.path))
        XCTAssertEqual(pixels.size, rotated.size)
        var bytes = [UInt8](repeating: 0, count: 200 * 100)
        let context = try XCTUnwrap(CGContext(
            data: &bytes,
            width: 100,
            height: 200,
            bitsPerComponent: 8,
            bytesPerRow: 100,
            space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ))
        try context.draw(XCTUnwrap(pixels.cgImage), in: CGRect(origin: .zero, size: rotated.size))
        // The top half of the rotated frame is black and the bottom half stays white.
        XCTAssertLessThan(bytes[25 * 100 + 50], 5)
        XCTAssertGreaterThan(bytes[175 * 100 + 50], 250)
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
        let sanitized = try XCTUnwrap(ShareImageEditor.cleaned(part).source)
        XCTAssertNil(try Data(contentsOf: sanitized).range(of: Data(marker.utf8)))
    }
}
