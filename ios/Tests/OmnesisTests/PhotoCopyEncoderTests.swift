// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CoreGraphics
import ImageIO
@testable import Omnesis
import XCTest

final class PhotoCopyEncoderTests: XCTestCase {
    private func picture(width: Int, height: Int, noise: Bool = false) throws -> CGImage {
        let context = try XCTUnwrap(CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        if noise, let data = context.data {
            let bytes = data.assumingMemoryBound(to: UInt8.self)
            var value: UInt32 = 7
            for index in 0 ..< context.bytesPerRow * height {
                value = value &* 1_664_525 &+ 1_013_904_223
                bytes[index] = index % 4 == 3 ? 255 : UInt8(value >> 24)
            }
        } else {
            context.setFillColor(CGColor(red: 0.8, green: 0.3, blue: 0.1, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: width, height: height / 2))
        }
        return try XCTUnwrap(context.makeImage())
    }

    func testTheLongestSideIsAtMost768AndTheShapeIsKept() throws {
        let copy = try XCTUnwrap(PhotoCopyEncoder.encode(picture(width: 4032, height: 3024)))
        XCTAssertEqual(copy.width, 768)
        XCTAssertEqual(copy.height, 576)
        let source = try XCTUnwrap(CGImageSourceCreateWithData(copy.jpeg as CFData, nil))
        let decoded = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(decoded.width, 768)
        XCTAssertEqual(decoded.height, 576)
        XCTAssertEqual(CGImageSourceGetType(source) as String?, "public.jpeg")
    }

    func testASmallPictureIsNotEnlarged() throws {
        let copy = try XCTUnwrap(PhotoCopyEncoder.encode(picture(width: 300, height: 120)))
        XCTAssertEqual(copy.width, 300)
        XCTAssertEqual(copy.height, 120)
    }

    func testAnExtremePanoramaKeepsAtLeastOnePixel() {
        let size = PhotoCopyEncoder.fittedSize(width: 20000, height: 10)
        XCTAssertEqual(size?.width, 768)
        XCTAssertEqual(size?.height, 1)
        XCTAssertNil(PhotoCopyEncoder.fittedSize(width: 0, height: 10))
    }

    func testTheHardestPictureStaysUnderTheLimit() throws {
        let copy = try XCTUnwrap(PhotoCopyEncoder.encode(picture(width: 768, height: 768, noise: true)))
        XCTAssertLessThanOrEqual(copy.jpeg.count, PhotoCopyEncoder.maximumBytes)
    }

    /// The steps a JPEG's brightness is rounded to say how hard it was compressed,
    /// whatever the picture. At libjpeg's quality 70 they add up to 2,211.
    func testACopyIsCompressedAsMuchAsTheOtherSourcesCopies() throws {
        let copy = try XCTUnwrap(PhotoCopyEncoder.encode(picture(width: 1000, height: 800)))
        let bytes = [UInt8](copy.jpeg)
        let marker = try XCTUnwrap(copy.jpeg.range(of: Data([0xFF, 0xDB]))).lowerBound
        // Marker, two bytes of length, then a table of one-byte steps numbered 0.
        XCTAssertEqual(bytes[marker + 4], 0)
        let steps = bytes[(marker + 5) ..< (marker + 69)].reduce(0) { $0 + Int($1) }
        XCTAssertEqual(Double(steps), 2211, accuracy: 220)
    }

    func testNoExifLocationOrOtherMetadataIsLeft() throws {
        let copy = try XCTUnwrap(PhotoCopyEncoder.encode(picture(width: 1000, height: 800)))
        XCTAssertNil(copy.jpeg.range(of: Data("Exif".utf8)))
        XCTAssertNil(copy.jpeg.range(of: Data("http://ns.adobe.com".utf8)))
    }

    func testMetadataBlocksAreCutOutAndThePictureStillDecodes() throws {
        let data = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil))
        let gps: [CFString: Any] = [kCGImagePropertyGPSLatitude: 12.5, kCGImagePropertyGPSLatitudeRef: "N"]
        try CGImageDestinationAddImage(
            destination,
            picture(width: 64, height: 48),
            [kCGImagePropertyGPSDictionary: gps] as CFDictionary
        )
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        let original = data as Data
        XCTAssertNotNil(original.range(of: Data("Exif".utf8)))

        let cleaned = PhotoCopyEncoder.withoutMetadata(original)
        XCTAssertNil(cleaned.range(of: Data("Exif".utf8)))
        let source = try XCTUnwrap(CGImageSourceCreateWithData(cleaned as CFData, nil))
        XCTAssertEqual(CGImageSourceCreateImageAtIndex(source, 0, nil)?.width, 64)
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        XCTAssertNil(properties?[kCGImagePropertyGPSDictionary])
    }

    func testNetworksAreReadFromThePath() {
        XCTAssertEqual(PhotoCopyNetworkMonitor.network(isUsable: false, isExpensive: false, isConstrained: false), .offline)
        XCTAssertEqual(PhotoCopyNetworkMonitor.network(isUsable: true, isExpensive: true, isConstrained: false), .metered)
        XCTAssertEqual(PhotoCopyNetworkMonitor.network(isUsable: true, isExpensive: false, isConstrained: true), .metered)
        XCTAssertEqual(PhotoCopyNetworkMonitor.network(isUsable: true, isExpensive: false, isConstrained: false), .unmetered)
    }
}
