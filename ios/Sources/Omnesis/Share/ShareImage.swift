// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import ImageIO
import UIKit
import Vision

enum ShareImage {
    static func thumbnail(_ source: URL, maxSize: Int) -> UIImage? {
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSize,
        ] as CFDictionary
        guard let image = CGImageSourceCreateWithURL(source as CFURL, nil),
              let pixels = CGImageSourceCreateThumbnailAtIndex(image, 0, options) else { return nil }
        return UIImage(cgImage: pixels)
    }

    /// Vision runs on the same bounded frame used for OCR. A QR payload is
    /// attachment text, even if its contents look like a web address.
    private static func codes(_ image: CGImage) -> [String] {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        do {
            try VNImageRequestHandler(cgImage: image).perform([request])
        } catch { return [] }
        var result: [String] = []
        for observation in request.results ?? [] {
            guard let code = observation.payloadStringValue,
                  !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  code.utf16.count <= 2048, !result.contains(code) else { continue }
            result.append(code)
            if result.count == 8 { break }
        }
        return result
    }

    /// Re-encode the full frame without source metadata or embedded thumbnails.
    static func cleaned(_ part: SharePart) throws -> SharePart {
        guard part.isImage, let source = part.source,
              let image = thumbnail(source, maxSize: 2400), let pixels = image.cgImage
        else { throw ShareError.unsupported }
        let target = source.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        guard let jpeg = image.jpegData(compressionQuality: 0.9) else { throw ShareError.unsupported }
        try jpeg.write(to: target, options: .completeFileProtection)
        let name = (part.value as NSString).deletingPathExtension + ".jpg"
        return SharePart(
            kind: .file,
            value: name,
            source: target,
            mimeType: "image/jpeg",
            details: SharePreviewDetails(size: jpeg.count),
            qrText: codes(pixels)
        )
    }
}
#endif
