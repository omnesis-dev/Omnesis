// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

/// An icon drawn as a filled rounded-square badge of one size, whatever the art is: an SF Symbol on
/// its colour, a logo centred on its background, or an app's own icon, which is already a badge and
/// fills the whole frame.
struct DesktopIconBadge: View {
    let art: DesktopIdentityArt
    var size: CGFloat = 32

    /// The share of the badge a logo or symbol takes, leaving the badge's colour around it.
    static let glyphScale: CGFloat = 0.6

    var body: some View {
        Group {
            if art.isAppIcon, let source = art.image, let image = DesktopIdentityImageCache.image(for: source) {
                Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
            } else if art.image != nil, !art.isAppIcon {
                DesktopIdentityIcon(art: art, size: size * Self.glyphScale)
                    .frame(width: size, height: size)
                    .background(art.badgeSurface, in: RoundedRectangle(cornerRadius: size * 0.24))
            } else {
                // A symbol, or an app icon not drawn yet: the identity icon's own badge at full size.
                DesktopIdentityIcon(art: DesktopIdentityArt(color: art.color, background: art.background, symbol: art.symbol), size: size)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

extension DesktopIdentityArt {
    private static let lightestDark: UInt32 = 0x60

    /// The colour behind the art. Most sources declare one dark enough to be a hole in a light
    /// window, so there the art stands on a pale tint of the source's own colour instead.
    var badgeSurface: Color {
        guard let background, let declared = Color(desktopHex: background) else {
            return DesktopTheme.accent.opacity(0.12)
        }
        guard Self.isDark(background) else { return declared }
        let accent = NSColor(color.flatMap(Color.init(desktopHex:)) ?? .gray)
        let tint = NSColor.white.blended(withFraction: 0.12, of: accent) ?? .white
        let dark = NSColor(declared)
        return Color(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : tint
        })
    }

    static func isDark(_ hex: String) -> Bool {
        guard let number = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "# ")), radix: 16) else { return false }
        return max((number >> 16) & 255, (number >> 8) & 255, number & 255) < lightestDark
    }
}

/// Safari's own app icon as a badge, so the guide and every tile show the browser people recognise
/// at the same size as the icons beside it. A Safari symbol on blue stands in until the system has
/// drawn the icon, or when it cannot.
@MainActor
enum DesktopSafariArt {
    static let fallback = DesktopIdentityArt(color: "#FFFFFF", background: "#1E88E5", symbol: "safari")
    private static var encoded: (png: Data, art: DesktopIdentityArt)?

    static var art: DesktopIdentityArt {
        guard let png = DesktopSystemIcons.shared.png(.application(bundleIdentifier: "com.apple.Safari")) else { return fallback }
        if let encoded, encoded.png == png { return encoded.art }
        let art = appIconArt(png: png, fallback: fallback)
        encoded = (png, art)
        return art
    }

    /// The app icon with the transparent margin the system draws around it cut away, so its
    /// shape fills the badge rather than sitting small inside it.
    static func appIconArt(png: Data, fallback: DesktopIdentityArt) -> DesktopIdentityArt {
        let trimmed = DesktopIconTrim.trimmed(png: png) ?? png
        var art = fallback
        art.image = "data:image/png;base64,\(trimmed.base64EncodedString())"
        art.isAppIcon = true
        return art
    }
}

/// Crops an icon to the square around its visible pixels.
enum DesktopIconTrim {
    /// Pixels at or below this alpha count as margin (a faint shadow edge is margin too).
    static let alphaThreshold: UInt8 = 24

    static func trimmed(png: Data) -> Data? {
        guard let source = NSBitmapImageRep(data: png)?.cgImage else { return nil }
        let width = source.width, height = source.height
        guard width > 0, height > 0 else { return nil }
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(source, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        var minX = width, minY = height, maxX = -1, maxY = -1
        for row in 0 ..< height {
            for column in 0 ..< width where pixels[(row * width + column) * 4 + 3] > alphaThreshold {
                minX = min(minX, column)
                maxX = max(maxX, column)
                minY = min(minY, row)
                maxY = max(maxY, row)
            }
        }
        guard maxX >= minX, maxY >= minY else { return nil }
        // Square, centred on the visible pixels, so the icon keeps its proportions.
        let side = max(maxX - minX + 1, maxY - minY + 1)
        let originX = max(0, min(width - side, (minX + maxX + 1 - side) / 2))
        let originY = max(0, min(height - side, (minY + maxY + 1 - side) / 2))
        guard side < max(width, height),
              let cropped = source.cropping(to: CGRect(x: originX, y: originY, width: min(side, width), height: min(side, height)))
        else { return png }
        return NSBitmapImageRep(cgImage: cropped).representation(using: .png, properties: [:])
    }
}
