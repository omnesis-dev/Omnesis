// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit

/// The Omnesis mark for the menu bar, as a template image so it follows the menu bar's colour. With a
/// dot, a small filled circle sits at its lower right, the way Tailscale marks a state that needs you.
@MainActor
enum DesktopMenuBarImage {
    static let size = NSSize(width: 18, height: 18)

    static func make(dot: Bool = false) -> NSImage {
        let mark = Bundle.main.image(forResource: NSImage.Name("OmnesisMenuMark"))
            ?? NSImage(systemSymbolName: "circle.hexagongrid", accessibilityDescription: nil)
        let image = NSImage(size: size, flipped: false) { rect in
            if dot {
                // Leave a clear ring around the dot so it reads apart from the mark.
                mark?.draw(in: rect)
                let badge = NSRect(x: rect.maxX - 8, y: rect.minY, width: 8, height: 8)
                NSGraphicsContext.current?.compositingOperation = .clear
                NSBezierPath(ovalIn: badge.insetBy(dx: -1.5, dy: -1.5)).fill()
                NSGraphicsContext.current?.compositingOperation = .sourceOver
                NSColor.black.setFill()
                NSBezierPath(ovalIn: badge).fill()
            } else {
                mark?.draw(in: rect)
            }
            return true
        }
        // Native status controls use the image's description when exposing their label.
        image.accessibilityDescription = "Omnesis"
        image.isTemplate = true
        return image
    }
}
