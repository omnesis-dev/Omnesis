// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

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
    func testPhotoEditsDiscardExcludedPixelsAndPrivateMetadata() throws {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 100)).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 200, height: 100))
        }
        let source = root.appendingPathComponent("photo.png")
        try XCTUnwrap(image.pngData()).write(to: source)
        let part = SharePart(kind: .file, value: "photo.png", source: source, mimeType: "image/png")
        let crop = CGRect(x: 0.25, y: 0, width: 0.5, height: 1)
        let changed = try ShareImageEditor.cleaned(part, crop: crop)
        let file = try XCTUnwrap(changed.source)
        XCTAssertNotEqual(file, source)
        XCTAssertEqual(changed.mimeType, "image/jpeg")
        let pixels = try XCTUnwrap(UIImage(contentsOfFile: file.path))
        XCTAssertEqual(pixels.size.width, pixels.size.height, accuracy: 1)
        let masked = try XCTUnwrap(ShareImageEditor.thumbnail(source, maxSize: 200, crop: crop, redact: true))
        var bytes = [UInt8](repeating: 0, count: 200 * 100)
        let context = try XCTUnwrap(CGContext(
            data: &bytes,
            width: 200,
            height: 100,
            bitsPerComponent: 8,
            bytesPerRow: 200,
            space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ))
        try context.draw(XCTUnwrap(masked.cgImage), in: CGRect(x: 0, y: 0, width: 200, height: 100))
        XCTAssertEqual(bytes[100], 0)
        XCTAssertEqual(bytes[199], 255)
    }
}
