// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis

/// How every page names and draws a source, resolved the way the web portal resolves it: the source
/// type's own descriptor, then the family entry its sources pushed to the library
/// (`/portal/source-meta.json`), then one account's own entry. A source no connected collector
/// describes — one a phone pushes, say — still has the name and icon its device pushed. A source
/// that is described nowhere reads as its type, one capitalised word per part, as the portal reads it.
struct DesktopSourceCatalog: Equatable {
    private(set) var descriptors: [String: DesktopDescriptor] = [:]
    private(set) var sourceTypes: [String: String] = [:]
    private(set) var metaById: [String: SourceMeta] = [:]
    private(set) var metaByType: [String: SourceMeta] = [:]

    init(descriptors: [DesktopDescriptor] = [], sources: [DesktopSource] = [], meta: [String: SourceMeta] = [:]) {
        update(descriptors: descriptors, sources: sources)
        self.meta = meta
    }

    mutating func update(descriptors: [DesktopDescriptor], sources: [DesktopSource]) {
        self.descriptors = Dictionary(descriptors.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        sourceTypes = Dictionary(sources.map { ($0.id, $0.type) }, uniquingKeysWith: { first, _ in first })
    }

    /// The library's pushed entries, keyed by a full source id (`type:account`) or a bare type.
    var meta: [String: SourceMeta] {
        get { metaById.merging(metaByType) { first, _ in first } }
        set {
            metaById = newValue.filter { $0.key.contains(":") }
            metaByType = newValue.filter { !$0.key.contains(":") }
        }
    }

    func type(of sourceId: String, declared: String? = nil) -> String {
        if let declared, !declared.isEmpty { return declared }
        return sourceTypes[sourceId] ?? sourceTypeOf(sourceId)
    }

    func identity(sourceId: String, sourceType: String? = nil) -> DesktopSourceIdentity {
        resolve(type: type(of: sourceId, declared: sourceType), account: metaById[sourceId])
    }

    func identity(type: String) -> DesktopSourceIdentity {
        resolve(type: type, account: nil)
    }

    /// Whether anything describes this source beyond its type's spelling, so a page can tell a
    /// source it has just learned of from one it will never know more about.
    func knows(sourceId: String, sourceType: String? = nil) -> Bool {
        let type = type(of: sourceId, declared: sourceType)
        return metaById[sourceId] != nil || metaByType[type] != nil || descriptors[type] != nil
    }

    private func resolve(type: String, account: SourceMeta?) -> DesktopSourceIdentity {
        let family = metaByType[type]
        let declared = descriptors[type]
        func given(_ value: String?) -> String? {
            guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return value
        }
        let art = declared?.art
        return DesktopSourceIdentity(
            type: type,
            name: given(account?.label) ?? given(family?.label) ?? given(declared?.name) ?? Self.readable(type),
            art: DesktopIdentityArt(
                image: given(account?.icon) ?? given(family?.icon) ?? given(art?.image),
                color: given(account?.accentColor) ?? given(family?.accentColor) ?? given(art?.color),
                background: given(account?.bgColor) ?? given(family?.bgColor) ?? given(art?.background),
                symbol: "doc.text"
            ),
            unitName: given(declared?.unitName)
        )
    }

    /// "apple-health" reads "Apple Health", the portal's own fallback for a type nothing names.
    static func readable(_ type: String) -> String {
        type.split(whereSeparator: { $0 == "-" || $0 == "_" || $0 == " " })
            .map { $0.prefix(1).uppercased() + $0.dropFirst() }
            .joined(separator: " ")
    }
}
