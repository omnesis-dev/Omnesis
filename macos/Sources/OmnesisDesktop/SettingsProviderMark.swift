// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
#if canImport(SwiftDraw)
import SwiftDraw
#endif
import SwiftUI

/// An AI service's mark, served as SVG by the library; no brand art ships with the app. While the
/// mark loads, or for a service without one, a symbol tile stands in.
struct DesktopProviderMark: View {
    let brandId: String
    var symbol = "sparkles"
    var size: CGFloat = 32
    var context: DesktopAPIContext?
    @Environment(\.colorScheme) private var colorScheme
    @State private var image: NSImage?

    private var remoteId: String? {
        ["", "local", "none", "http"].contains(brandId) ? nil : brandId
    }

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                    .padding(size * 0.18)
                    .frame(width: size, height: size)
                    .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: size * 0.24))
                    .overlay(RoundedRectangle(cornerRadius: size * 0.24).strokeBorder(DesktopTheme.border))
            } else {
                Image(systemName: symbol)
                    .font(.system(size: size * 0.46, weight: .semibold))
                    .foregroundStyle(DesktopTheme.accent)
                    .frame(width: size, height: size)
                    .background(DesktopTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: size * 0.24))
            }
        }
        .accessibilityHidden(true)
        .task(id: "\(context?.id ?? 0)/\(remoteId ?? "-")/\(colorScheme == .dark)") {
            guard let context, let remoteId else { return }
            image = await DesktopProviderMarkCache.image(remoteId, dark: colorScheme == .dark, context: context)
        }
    }
}

@MainActor
private enum DesktopProviderMarkCache {
    private static var images: [String: NSImage] = [:]
    private static var missing: Set<String> = []

    static func image(_ id: String, dark: Bool, context: DesktopAPIContext) async -> NSImage? {
        let key = "\(context.id)/\(id)/\(dark)"
        if let cached = images[key] { return cached }
        guard !missing.contains(key) else { return nil }
        guard let data = try? await context.perform({ try await $0.admin.modelProviderLogo(providerId: id) }) else {
            missing.insert(key)
            return nil
        }
        guard let image = render(data, dark: dark) else {
            missing.insert(key)
            return nil
        }
        if images.count > 64 { images.removeAll() }
        images[key] = image
        return image
    }

    /// Marks drawn with `currentColor` take the page's ink colour.
    private static func render(_ data: Data, dark: Bool) -> NSImage? {
        guard var text = String(data: data, encoding: .utf8) else { return nil }
        text = text.replacingOccurrences(of: "currentColor", with: dark ? "#F0F2F5" : "#20242B")
        let svg = Data(text.utf8)
        #if canImport(SwiftDraw)
        if let drawing = SVG(data: svg) {
            let factor = 64 / max(drawing.size.width, drawing.size.height, 1)
            return drawing.scaled(factor).rasterize(scale: 2)
        }
        #endif
        return NSImage(data: svg)
    }
}
