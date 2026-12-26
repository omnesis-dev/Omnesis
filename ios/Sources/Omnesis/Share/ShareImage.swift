// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import CoreImage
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
        let payloads = autoreleasepool {
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr]
            try? VNImageRequestHandler(cgImage: image).perform([request])
            return request.results?.compactMap(\.payloadStringValue) ?? []
        }
        var result: [String] = []
        for code in payloads.isEmpty ? fallbackCodes(image) : payloads {
            guard !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  code.utf16.count <= 2048, !result.contains(code) else { continue }
            result.append(code)
            if result.count == 8 { break }
        }
        return result
    }

    /// A second decoder covers frames that Vision misses, including when
    /// hardware acceleration is unavailable. Bound the extra working set.
    private static func fallbackCodes(_ image: CGImage) -> [String] {
        let context = CIContext(options: [.useSoftwareRenderer: true, .cacheIntermediates: false])
        let detector = CIDetector(
            ofType: CIDetectorTypeQRCode,
            context: context,
            options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]
        )
        let scale = min(1, 1200 / CGFloat(max(image.width, image.height)))
        let input = CIImage(cgImage: image).transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        return detector?.features(in: input).compactMap { ($0 as? CIQRCodeFeature)?.messageString } ?? []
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
