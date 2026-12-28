// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit

/// Invented scenes drawn in code, standing for the small copies a library keeps of its pictures.
@MainActor
enum DrawnPicture {
    case harbour, lake

    static let size = CGSize(width: 480, height: 320)

    var png: Data {
        let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(Self.size.width), pixelsHigh: Int(Self.size.height), bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        )!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        switch self {
        case .harbour: Self.drawHarbour()
        case .lake: Self.drawLake()
        }
        NSGraphicsContext.restoreGraphicsState()
        return bitmap.representation(using: .png, properties: [:])!
    }

    /// Three boats at anchor under a red evening sky.
    private static func drawHarbour() {
        fade([0x3B2A5C, 0xB2456E, 0xF59E5B, 0xFFD88A], from: 320, to: 130)
        disc(center: CGPoint(x: 330, y: 158), radius: 24, color(0xFFF1C4))
        shape([(0, 130), (0, 172), (70, 196), (128, 180), (190, 150), (240, 130)], 0x3A2C4E)
        fade([0xF0A066, 0x8C4A74, 0x2C2A52], from: 130, to: 0)
        for (y, width) in [(118, 90), (102, 64), (84, 74), (64, 44), (44, 56)] {
            shape([(330 - width / 2, y), (330 + width / 2, y), (330 + width / 2 - 8, y - 4), (330 - width / 2 + 8, y - 4)], 0xFFDFA0, 0.7)
        }
        boat(x: 110, y: 78, scale: 1, hull: 0x1F6F78)
        boat(x: 236, y: 112, scale: 0.55, hull: 0x4B3A57)
        boat(x: 390, y: 48, scale: 1.25, hull: 0xB23A34)
    }

    /// An orange tent on the shore, snow on the peaks behind the water.
    private static func drawLake() {
        fade([0x5E9BD0, 0xBFDDF0], from: 320, to: 150)
        shape([(0, 150), (90, 262), (150, 196), (236, 296), (322, 190), (392, 250), (480, 150)], 0x6E7F9C)
        shape([(66, 232), (90, 262), (112, 238), (98, 242), (88, 230)], 0xFFFFFF)
        shape([(204, 259), (236, 296), (266, 259), (248, 266), (234, 254), (220, 266)], 0xFFFFFF)
        shape([(368, 229), (392, 250), (416, 222), (400, 228), (388, 220)], 0xFFFFFF)
        shape([(0, 150), (0, 172), (120, 182), (260, 168), (480, 184), (480, 150)], 0x2F5D46)
        fade([0x8FC1D6, 0x3E7896], from: 150, to: 50)
        for (x, y, width) in [(60, 128, 90), (210, 112, 130), (330, 96, 100), (120, 88, 110)] {
            shape([(x, y), (x + width, y), (x + width - 12, y - 3), (x + 12, y - 3)], 0xFFFFFF, 0.25)
        }
        shape([(0, 0), (0, 62), (150, 74), (320, 48), (480, 60), (480, 0)], 0x5C8A3C)
        shape([(96, 40), (150, 112), (214, 40)], 0xE9792B)
        shape([(136, 40), (150, 112), (170, 40)], 0x8A3F12)
        for (x, height) in [(388, 110), (422, 136), (456, 104)] {
            shape([(x - 24, 34), (x, 34 + height), (x + 24, 34)], 0x1E4632)
        }
    }

    private static func boat(x: CGFloat, y: CGFloat, scale: CGFloat, hull: Int) {
        func at(_ points: [(CGFloat, CGFloat)]) -> [(CGFloat, CGFloat)] {
            points.map { (x + $0.0 * scale, y + $0.1 * scale) }
        }
        shape(at([(-46, 14), (46, 14), (34, -8), (-34, -8)]), hull)
        shape(at([(-46, 14), (46, 14), (44, 9), (-44, 9)]), 0xF6EAD2)
        shape(at([(-14, 14), (-14, 32), (18, 32), (18, 14)]), 0xF6EAD2)
        shape(at([(-6, 20), (-6, 28), (4, 28), (4, 20)]), 0x31445C)
        shape(at([(-1, 32), (-1, 96), (2, 96), (2, 32)]), 0x3A2A28)
        shape(at([(2, 94), (40, 20), (39, 19), (2, 90)]), 0x3A2A28)
    }

    private static func color(_ hex: Int, _ alpha: CGFloat = 1) -> NSColor {
        NSColor(
            deviceRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255,
            alpha: alpha
        )
    }

    private static func fade(_ colors: [Int], from top: CGFloat, to bottom: CGFloat) {
        NSGradient(colors: colors.map { color($0) })?
            .draw(in: NSRect(x: 0, y: bottom, width: size.width, height: top - bottom), angle: -90)
    }

    private static func disc(center: CGPoint, radius: CGFloat, _ color: NSColor) {
        color.setFill()
        NSBezierPath(ovalIn: NSRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)).fill()
    }

    private static func shape(_ points: [(CGFloat, CGFloat)], _ hex: Int, _ alpha: CGFloat = 1) {
        let path = NSBezierPath()
        for (index, point) in points.enumerated() {
            let place = CGPoint(x: point.0, y: point.1)
            if index == 0 { path.move(to: place) } else { path.line(to: place) }
        }
        path.close()
        color(hex, alpha).setFill()
        path.fill()
    }

    private static func shape(_ points: [(Int, Int)], _ hex: Int, _ alpha: CGFloat = 1) {
        shape(points.map { (CGFloat($0.0), CGFloat($0.1)) }, hex, alpha)
    }
}
