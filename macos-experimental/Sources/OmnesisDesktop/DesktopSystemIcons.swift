// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Observation
import UniformTypeIdentifiers

/// Icons the system draws for an app or a file type, rendered once each off the main thread.
///
/// The system produces such an icon on demand, which can take seconds, and on a Mac without a usable graphics
/// processor (a virtual machine, for one) minutes or never. Drawing one while a view is laid out would hold every
/// window that long, so a view asks here and shows its own fallback until the icon is ready; reading `image(_:)`
/// inside a view's body redraws it when the icon arrives.
@MainActor @Observable
final class DesktopSystemIcons {
    static let shared = DesktopSystemIcons()

    enum Subject: Hashable, Sendable {
        case application(bundleIdentifier: String)
        case fileType(UTType)
    }

    /// Every icon is rendered at this size, in points, at twice its pixel density; views scale it down.
    nonisolated static let points: CGFloat = 64

    private struct Icon {
        let image: NSImage
        let png: Data
    }

    private var rendered: [Subject: Icon] = [:]
    /// Subjects already given to the renderer, including those it found no icon for.
    @ObservationIgnored private var requested: Set<Subject> = []
    /// One render at a time: an icon the system never finishes holds this queue rather than another thread per view.
    nonisolated private static let queue = DispatchQueue(label: "dev.omnesis.desktop.system-icons", qos: .utility)

    /// The subject's icon once rendered; nil until then, or when the system has none for it.
    func image(_ subject: Subject) -> NSImage? {
        icon(subject)?.image
    }

    /// The subject's icon as PNG data, for views that take an image by its encoded form.
    func png(_ subject: Subject) -> Data? {
        icon(subject)?.png
    }

    private func icon(_ subject: Subject) -> Icon? {
        if let icon = rendered[subject] { return icon }
        if requested.insert(subject).inserted {
            Self.queue.async { [weak self] in
                let png = Self.renderPNG(subject)
                Task { @MainActor in self?.finish(subject, png: png) }
            }
        }
        return nil
    }

    private func finish(_ subject: Subject, png: Data?) {
        guard let png, let image = NSImage(data: png) else { return }
        image.size = NSSize(width: Self.points, height: Self.points)
        rendered[subject] = Icon(image: image, png: png)
    }

    /// Draws the system's icon into a bitmap this queue owns, so nothing on screen waits for it.
    nonisolated private static func renderPNG(_ subject: Subject) -> Data? {
        let icon: NSImage
        switch subject {
        case .application(let bundleIdentifier):
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier) else { return nil }
            icon = NSWorkspace.shared.icon(forFile: url.path)
        case .fileType(let type):
            icon = NSWorkspace.shared.icon(for: type)
        }
        let pixels = Int(points * 2)
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ) else { return nil }
        // A context takes its scale from the size the bitmap has when it is made.
        bitmap.size = NSSize(width: points, height: points)
        guard let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        icon.draw(in: NSRect(x: 0, y: 0, width: points, height: points))
        context.flushGraphics()
        NSGraphicsContext.restoreGraphicsState()
        return bitmap.representation(using: .png, properties: [:])
    }
}
