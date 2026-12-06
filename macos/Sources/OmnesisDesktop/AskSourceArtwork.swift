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
    private var loadingFor: ObjectIdentifier?
    /// Providers whose mark is in `DesktopProviderMarkCache`; observed so a loaded mark redraws.
    private var providerMarks: Set<String> = []

    /// Takes the descriptors and sources the app already holds.
    func update(descriptors: [DesktopDescriptor], sources: [DesktopSource]) {
        self.descriptors = Dictionary(descriptors.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        sourceTypes = Dictionary(sources.map { ($0.id, $0.type) }, uniquingKeysWith: { first, _ in first })
    }

    /// Reads the per-account artwork once per library connection; a failed read is tried again on the next
    /// load. Missing artwork falls back to descriptor art.
    func load(from api: DesktopAPI) async {
        let identity = ObjectIdentifier(api)
        guard loadedFor != identity else { return }
        if loadingFor != identity {
            // Another library's artwork never stands in for this one's.
            metaById = [:]
            metaByType = [:]
        }
        loadingFor = identity
        guard let meta = try? await api.admin.fetchSourceMeta(), loadingFor == identity else { return }
        metaById = meta.filter { $0.key.contains(":") }
        metaByType = meta.filter { !$0.key.contains(":") }
        loadedFor = identity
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
        guard !providerMarks.contains(providerId),
              await DesktopProviderMarkCache.load(providerId, scope: ObjectIdentifier(api), fetch: {
                  try await api.admin.modelProviderLogo(providerId: providerId)
              }) != nil else { return }
        providerMarks.insert(providerId)
    }

    func setProviderMark(_ svg: String, for providerId: String) {
        if DesktopProviderMarkCache.store(providerId, svg: Data(svg.utf8)) != nil { providerMarks.insert(providerId) }
    }

    /// The provider's mark as a template image, drawn in the surrounding text colour.
    func providerMark(_ providerId: String, dark _: Bool) -> NSImage? {
        guard providerMarks.contains(providerId) else { return nil }
        return DesktopProviderMarkCache.cached(providerId)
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
