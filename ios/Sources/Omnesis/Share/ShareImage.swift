// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import CoreImage
import ImageIO
import UIKit
import Vision
import os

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
        let log = Logger(subsystem: "dev.omnesis.ios", category: "share")
        let clock = ContinuousClock()
        var mark = clock.now
        func lap(_ step: String) {
            let ms = Int(mark.duration(to: clock.now) / .milliseconds(1))
            log.notice("Diag: \(step, privacy: .public) took \(ms, privacy: .public) ms")
            mark = clock.now
        }
        guard part.isImage, let source = part.source,
              let image = thumbnail(source, maxSize: 2400), let pixels = image.cgImage
        else { throw ShareError.unsupported }
        lap("thumbnail \(pixels.width)x\(pixels.height)")
        let target = source.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        guard let jpeg = image.jpegData(compressionQuality: 0.9) else { throw ShareError.unsupported }
        lap("jpeg")
        try jpeg.write(to: target, options: .completeFileProtection)
        lap("write")
        diagnose(pixels, log: log, lap: lap)
        let qr = codes(pixels)
        lap("codes")
        let name = (part.value as NSString).deletingPathExtension + ".jpg"
        return SharePart(
            kind: .file,
            value: name,
            source: target,
            mimeType: "image/jpeg",
            details: SharePreviewDetails(size: jpeg.count),
            qrText: qr
        )
    }

    private static func diagnose(_ image: CGImage, log: Logger, lap: (String) -> Void) {
        for attempt in 1...2 {
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr]
            do {
                try VNImageRequestHandler(cgImage: image).perform([request])
                lap("vision #\(attempt) results \(request.results?.count ?? -1)")
            } catch {
                lap("vision #\(attempt) error \(error)")
            }
        }
        let cpu = VNDetectBarcodesRequest()
        cpu.symbologies = [.qr]
        cpu.usesCPUOnly = true
        do {
            try VNImageRequestHandler(cgImage: image).perform([cpu])
            lap("vision cpu results \(cpu.results?.count ?? -1)")
        } catch {
            lap("vision cpu error \(error)")
        }
        let software = CIContext(options: [.useSoftwareRenderer: true, .cacheIntermediates: false])
        lap("software context")
        let high = CIDetector(ofType: CIDetectorTypeQRCode, context: software, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])
        lap("software detector")
        let found = high?.features(in: CIImage(cgImage: image)).count ?? -1
        lap("software features \(found)")
        let found2 = high?.features(in: CIImage(cgImage: image)).count ?? -1
        lap("software features again \(found2)")
        let plain = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyLow])
        lap("default detector")
        let found3 = plain?.features(in: CIImage(cgImage: image)).count ?? -1
        lap("default features \(found3)")
        _ = log
    }
}
#endif
