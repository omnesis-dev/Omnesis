// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Observation
import Omnesis
import SwiftUI

/// The library's source names and icons (``DesktopSourceCatalog``) and the AI providers' marks. The
/// store owns one for the current library, so every page draws a source the same way. Nothing here
/// knows any source by name.
@MainActor @Observable
final class DesktopSourceArtwork {
    private(set) var catalog = DesktopSourceCatalog()
    private var loadedFor: ObjectIdentifier?
    private var loadingFor: ObjectIdentifier?
    /// Providers whose mark is in `DesktopProviderMarkCache`; observed so a loaded mark redraws.
    private var providerMarks: Set<String> = []

    /// Takes the descriptors and sources the app already holds.
    func update(descriptors: [DesktopDescriptor], sources: [DesktopSource]) {
        var next = catalog
        next.update(descriptors: descriptors, sources: sources)
        if next != catalog { catalog = next }
    }

    /// Forgets another library's entries.
    func reset() {
        catalog = DesktopSourceCatalog()
        loadedFor = nil
        loadingFor = nil
    }

    /// Takes the entries the library's sources pushed, read for `api`.
    func apply(meta: [String: SourceMeta], for api: DesktopAPI) {
        loadedFor = ObjectIdentifier(api)
        if catalog.meta != meta { catalog.meta = meta }
    }

    /// Reads the pushed entries once per library connection; a failed read is tried again on the next
    /// load, and the store reads them again on each refresh. Missing entries fall back to descriptors.
    func load(from api: DesktopAPI) async {
        let identity = ObjectIdentifier(api)
        guard loadedFor != identity else { return }
        if loadingFor != identity {
            // Another library's artwork never stands in for this one's.
            catalog.meta = [:]
        }
        loadingFor = identity
        guard let meta = try? await api.admin.fetchSourceMeta(), loadingFor == identity else { return }
        apply(meta: meta, for: api)
    }

    func type(of sourceId: String, declared: String? = nil) -> String {
        catalog.type(of: sourceId, declared: declared)
    }

    func art(sourceId: String, sourceType: String? = nil) -> DesktopIdentityArt {
        catalog.identity(sourceId: sourceId, sourceType: sourceType).art
    }

    /// The colour of a source's stretch of a timeline.
    func accent(sourceId: String?) -> Color {
        guard let sourceId, let hex = art(sourceId: sourceId).color else { return DesktopTheme.decorative }
        return Color(desktopHex: hex) ?? DesktopTheme.decorative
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
    func name(sourceId: String, sourceType: String? = nil) -> String {
        catalog.identity(sourceId: sourceId, sourceType: sourceType).name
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
