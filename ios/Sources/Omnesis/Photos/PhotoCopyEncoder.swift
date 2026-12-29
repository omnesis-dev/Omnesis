// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CoreGraphics
import Foundation
import ImageIO

/// Turns a picture into the small JPEG the gateway keeps: longest side at most
/// `maximumSide`, never enlarged, and nothing in the file but the picture.
enum PhotoCopyEncoder {
    static let maximumSide = 768
    static let maximumBytes = 512 * 1024
    /// Tried in turn until the file fits `maximumBytes`. ImageIO's scale is its
    /// own: these are about 70 and 45 on the libjpeg scale the other sources'
    /// small copies are made with, where ImageIO's 0.7 would be about 91.
    private static let qualities = [0.43, 0.3]

    struct Encoded: Equatable {
        let jpeg: Data
        let width: Int
        let height: Int
    }

    /// `picture` is already the right way up.
    static func encode(_ picture: CGImage) -> Encoded? {
        guard let size = fittedSize(width: picture.width, height: picture.height),
              let drawn = redraw(picture, width: size.width, height: size.height) else { return nil }
        for quality in qualities {
            guard let jpeg = jpeg(drawn, quality: quality) else { return nil }
            if jpeg.count <= maximumBytes {
                return Encoded(jpeg: jpeg, width: size.width, height: size.height)
            }
        }
        return nil
    }

    static func fittedSize(width: Int, height: Int) -> (width: Int, height: Int)? {
        guard width > 0, height > 0 else { return nil }
        let scale = min(1, Double(maximumSide) / Double(max(width, height)))
        return (max(1, Int((Double(width) * scale).rounded())), max(1, Int((Double(height) * scale).rounded())))
    }

    /// Fresh sRGB pixels on white, so neither transparency nor anything the
    /// original carried beside its pixels is kept.
    private static func redraw(_ picture: CGImage, width: Int, height: Int) -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: 0,
                  space: space,
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
              ) else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(bounds)
        context.interpolationQuality = .high
        context.draw(picture, in: bounds)
        return context.makeImage()
    }

    private static func jpeg(_ image: CGImage, quality: Double) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return withoutMetadata(data as Data)
    }

    /// `jpeg` without its APP1 (Exif, XMP), APP13 (IPTC) and comment blocks.
    /// ImageIO writes an Exif block of its own even for bare pixels.
    static func withoutMetadata(_ jpeg: Data) -> Data {
        let bytes = [UInt8](jpeg)
        guard bytes.count > 4, bytes[0] == 0xFF, bytes[1] == 0xD8 else { return jpeg }
        var output = Data(bytes[0 ..< 2])
        var index = 2
        while index + 4 <= bytes.count, bytes[index] == 0xFF {
            let marker = bytes[index + 1]
            // From the start of the scan on, the rest is the picture.
            if marker == 0xDA { break }
            let end = index + 2 + Int(bytes[index + 2]) * 256 + Int(bytes[index + 3])
            guard end <= bytes.count else { return jpeg }
            if marker != 0xE1, marker != 0xED, marker != 0xFE {
                output.append(contentsOf: bytes[index ..< end])
            }
            index = end
        }
        output.append(contentsOf: bytes[index...])
        return output
    }
}
