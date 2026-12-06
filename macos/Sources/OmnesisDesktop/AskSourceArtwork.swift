// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Observation
import Omnesis
import SwiftUI

/// The icon and name a document's source declares, read from the source descriptors and the library's
/// per-account artwork. Nothing here knows any source by name.
@MainActor @Observable
final class DesktopSourceArtwork {
    private var metaById: [String: SourceMeta] = [:]
    private var metaByType: [String: SourceMeta] = [:]
    private var descriptors: [String: DesktopDescriptor] = [:]
    private var sourceTypes: [String: String] = [:]
    private var loadedFor: ObjectIdentifier?
    private var providerMarks: [String: String] = [:]
    /// Decoded marks, filled while views draw, so reading them must not notify observers.
    @ObservationIgnored private var providerImages: [String: NSImage] = [:]

    /// Takes the descriptors and sources the app already holds.
    func update(descriptors: [DesktopDescriptor], sources: [DesktopSource]) {
        self.descriptors = Dictionary(descriptors.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        sourceTypes = Dictionary(sources.map { ($0.id, $0.type) }, uniquingKeysWith: { first, _ in first })
    }

    /// Reads the per-account artwork once per library connection. Missing artwork falls back to descriptor art.
    func load(from api: DesktopAPI) async {
        let identity = ObjectIdentifier(api)
        guard loadedFor != identity else { return }
        loadedFor = identity
        guard let meta = try? await api.admin.fetchSourceMeta(), loadedFor == identity else { return }
        metaById = meta.filter { $0.key.contains(":") }
        metaByType = meta.filter { !$0.key.contains(":") }
    }

    func type(of sourceId: String, declared: String? = nil) -> String {
        if let declared, !declared.isEmpty { return declared }
        if let known = sourceTypes[sourceId] { return known }
        return sourceId.split(separator: ":", maxSplits: 1).first.map(String.init) ?? sourceId
    }

    func art(sourceId: String, sourceType: String? = nil) -> DesktopIdentityArt {
        let type = type(of: sourceId, declared: sourceType)
        let descriptor = descriptors[type]?.art
        let meta = metaById[sourceId] ?? metaByType[type]
        func given(_ value: String?) -> String? {
            value?.isEmpty == false ? value : nil
        }
        return DesktopIdentityArt(
            image: given(meta?.icon) ?? descriptor?.image,
            color: given(meta?.accentColor) ?? descriptor?.color,
            background: given(meta?.bgColor) ?? descriptor?.background,
            symbol: "doc.text"
        )
    }

    /// Reads the AI provider's mark from the library's cached logo route, once per provider.
    func loadProviderMark(_ providerId: String, from api: DesktopAPI) async {
        guard providerMarks[providerId] == nil,
              let data = try? await api.admin.modelProviderLogo(providerId: providerId),
              let svg = String(data: data, encoding: .utf8) else { return }
        setProviderMark(svg, for: providerId)
    }

    func setProviderMark(_ svg: String, for providerId: String) {
        providerMarks[providerId] = svg
    }

    /// The provider's mark drawn in the page's text colour; marks are monochrome and use `currentColor`.
    func providerMark(_ providerId: String, dark: Bool) -> NSImage? {
        guard let svg = providerMarks[providerId] else { return nil }
        let key = "\(providerId)/\(dark)"
        if let image = providerImages[key] { return image }
        let tinted = svg.replacingOccurrences(of: "currentColor", with: dark ? "#C9CDD4" : "#5B616B")
        guard let image = NSImage(data: Data(tinted.utf8)) else { return nil }
        providerImages[key] = image
        return image
    }

    /// The source's own name, such as the one shown on the Sources page.
    func name(sourceId: String, sourceType: String? = nil) -> String? {
        let type = type(of: sourceId, declared: sourceType)
        return metaById[sourceId]?.label ?? descriptors[type]?.name ?? metaByType[type]?.label
    }
}

/// A document's source icon at the size rows and chips use.
struct AskSourceIcon: View {
    @Environment(DesktopSourceArtwork.self) private var artwork
    let sourceId: String
    var sourceType: String?
    var size: CGFloat = 14

    var body: some View {
        DesktopIdentityIcon(art: artwork.art(sourceId: sourceId, sourceType: sourceType), size: size)
            .clipShape(RoundedRectangle(cornerRadius: size / 6))
    }
}
