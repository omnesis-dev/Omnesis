// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

struct SearchFacet: Equatable, Identifiable {
    let value: String
    let count: Int
    var id: String {
        value
    }
}

/// How the loaded results split by document type and by source, largest first.
struct SearchFacets: Equatable {
    let types: [SearchFacet]
    let sources: [SearchFacet]

    init(_ results: [SearchResultItem]) {
        types = Self.counts(results.map(\.documentType))
        sources = Self.counts(results.map(\.sourceId))
    }

    private init(types: [SearchFacet], sources: [SearchFacet]) {
        self.types = types
        self.sources = sources
    }

    /// These counts, without a line that `first` had too little to show.
    func keepingLines(of first: SearchFacets) -> SearchFacets {
        SearchFacets(types: first.types.count > 1 ? types : [], sources: first.sources.count > 1 ? sources : [])
    }

    /// Equal counts keep the order the results came in.
    private static func counts(_ values: [String]) -> [SearchFacet] {
        var order: [String] = []
        var counts: [String: Int] = [:]
        for value in values where value.nilIfBlank != nil {
            if counts[value] == nil { order.append(value) }
            counts[value, default: 0] += 1
        }
        return order.enumerated()
            .map { (offset: $0.offset, facet: SearchFacet(value: $0.element, count: counts[$0.element] ?? 0)) }
            .sorted { ($1.facet.count, $0.offset) < ($0.facet.count, $1.offset) }
            .map(\.facet)
    }

    /// `query` narrowed by one more `key:value`, or unchanged when it already carries it.
    static func narrowed(_ query: String, key: String, value: String) -> String {
        let token = value.contains(where: \.isWhitespace) ? "\(key):\"\(value)\"" : "\(key):\(value)"
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if " \(text) ".range(of: " \(token) ", options: .caseInsensitive) != nil { return text }
        return text.isEmpty ? token : "\(text) \(token)"
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Counts above the results; tapping one searches again with that filter added.
@available(iOS 17.0, *)
struct SearchFacetRows: View {
    let facets: SearchFacets
    let store: AppStore
    let onNarrow: (_ key: String, _ value: String) -> Void

    var body: some View {
        // Results that are all one type, or all from one source, leave nothing to narrow.
        if facets.types.count > 1 {
            line(String(localized: "By Type")) {
                ForEach(facets.types) { facet in
                    chip(docTypeLabel(facet.value) ?? facet.value, facet: facet, key: "type") { EmptyView() }
                }
            }
        }
        if facets.sources.count > 1 {
            line(String(localized: "By Source")) {
                ForEach(facets.sources) { facet in
                    let name = store.sourceLabel(forSourceId: facet.value)
                        ?? store.sourceDisplayName(forType: sourceTypeFromId(facet.value))
                    chip(name, facet: facet, key: "source") {
                        SourceIconView(sourceId: facet.value, store: store, size: 14)
                    }
                }
            }
        }
    }

    private func line(_ title: String, @ViewBuilder chips: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
            Text(title)
                .scaledFont(size: 11)
                .foregroundStyle(Theme.textMuted)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Theme.Spacing.sm) { chips() }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func chip(_ label: String, facet: SearchFacet, key: String, @ViewBuilder icon: () -> some View) -> some View {
        Button { onNarrow(key, facet.value) } label: {
            HStack(spacing: 6) {
                icon()
                Text(label)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textPrimary)
                Text(facet.count.formatted())
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textMuted)
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 36)
            .background(Theme.bgSecondary)
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("search.facet.\(key).\(facet.value)")
    }
}
#endif
