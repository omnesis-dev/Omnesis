// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
#if canImport(SwiftDraw)
import SwiftDraw
#endif
import SwiftUI

/// An AI service's logo, served by the library from the Models.dev catalog (`/model-logos/<id>.svg`);
/// no brand art ships with the app. The logo is drawn as a template in the page's ink colour, the
/// way the web portal masks it. While it loads, or for a runtime without one, a symbol tile stands in.
struct DesktopProviderMark: View {
    let brandId: String
    var symbol = "sparkles"
    var size: CGFloat = 32
    var context: DesktopAPIContext?
    @State private var image: NSImage?

    /// The catalog id whose logo stands for `brandId`, or nil for runtimes the catalog has no logo for.
    static func logoId(_ brandId: String) -> String? {
        switch brandId {
        case "", "local", "replay", "typesafe", "http", "none": nil
        // A ChatGPT plan and Claude Code sign-ins carry their maker's logo.
        case "codex", "chatgpt": "openai"
        case "claude-code": "anthropic"
        default: brandId
        }
    }

    var body: some View {
        let logoId = Self.logoId(brandId)
        Group {
            if let image = image ?? logoId.flatMap(DesktopProviderMarkCache.cached) {
                Image(nsImage: image).renderingMode(.template).resizable().interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .foregroundStyle(DesktopTheme.ink)
                    .padding(size * 0.2)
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
        .task(id: "\(context?.id ?? 0)/\(logoId ?? "-")") {
            // A different service never shows the previous service's logo, even while its own loads.
            image = nil
            guard let context, let logoId, DesktopProviderMarkCache.cached(logoId) == nil else { return }
            image = await DesktopProviderMarkCache.load(logoId, context: context)
        }
    }
}

/// Logos by catalog id, shared by Settings and Ask. A logo is the same on every library, so one
/// cache serves them all; only the record of logos a library lacks belongs to that library.
@MainActor
enum DesktopProviderMarkCache {
    /// Larger files are not logos; they are refused before parsing.
    static let maximumBytes = 256 * 1024
    private static var images: [String: NSImage] = [:]
    private static var missing: Set<String> = []
    private static var missingScope: AnyHashable?

    static func cached(_ id: String) -> NSImage? {
        images[id]
    }

    /// Keeps a logo's SVG; the library's logo route and renders both arrive here.
    @discardableResult
    static func store(_ id: String, svg: Data) -> NSImage? {
        guard svg.count <= maximumBytes, let image = template(svg) else { return nil }
        if images.count > 64 { images.removeAll() }
        images[id] = image
        missing.remove(id)
        return image
    }

    static func load(_ id: String, context: DesktopAPIContext) async -> NSImage? {
        await load(id, scope: context.id) { try await context.perform { try await $0.admin.modelProviderLogo(providerId: id) } }
    }

    /// Loads a logo once. A library that has no logo for `id`, or serves something that isn't one,
    /// is not asked again until the library (`scope`) changes; a timeout or network error is retried.
    static func load(_ id: String, scope: AnyHashable, fetch: () async throws -> Data) async -> NSImage? {
        if missingScope != scope {
            missing.removeAll()
            missingScope = scope
        }
        if let cached = images[id] { return cached }
        guard !missing.contains(id) else { return nil }
        do {
            let data = try await fetch()
            if let image = store(id, svg: data) { return image }
            missing.insert(id)
        } catch GatewayClient.Error.notFound, GatewayClient.Error.invalidResponse {
            missing.insert(id)
        } catch is CancellationError {
        } catch {
            DesktopSettingsError.record(error, "Loading the \(id) logo failed")
        }
        return nil
    }

    /// Rasterizes the SVG and marks it as a template, so only its shape is drawn.
    private static func template(_ data: Data) -> NSImage? {
        var image: NSImage?
        #if canImport(SwiftDraw)
        if let drawing = SVG(data: data) {
            let factor = 64 / max(drawing.size.width, drawing.size.height, 1)
            image = drawing.scaled(factor).rasterize(scale: 2)
        }
        #endif
        if image == nil { image = NSImage(data: data) }
        image?.isTemplate = true
        return image
    }
}
