// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// Which source types a person can add, and how the Add a source page groups them. Groups follow
/// what each descriptor declares, never a source's name.
enum DesktopAddSourceCatalog {
    enum Group: String, CaseIterable, Identifiable {
        case thisMac = "On your computer"
        case accounts = "Online accounts"
        case apps = "Apps and devices"
        case experimental = "Experimental"
        var id: Self {
            self
        }
    }

    /// Push-based types appear only when they carry a guide that explains how to connect them.
    /// Types come in the order their descriptors ask for (what most people have first), then by name.
    static func choices(_ descriptors: [DesktopDescriptor]) -> [DesktopDescriptor] {
        descriptors.filter { $0.hasCompanionGuide || $0.pushBased != true }.sorted { lhs, rhs in
            switch (lhs.catalogRank, rhs.catalogRank) {
            case let (left?, right?) where left != right: return left < right
            case (.some, nil): return true
            case (nil, .some): return false
            default: return lhs.name.localizedStandardCompare(rhs.name) == .orderedAscending
            }
        }
    }

    /// The first types to suggest to someone with no sources: the ranked, stable ones. A library whose
    /// descriptors rank nothing suggests its stable types by name.
    static func suggestions(_ descriptors: [DesktopDescriptor], limit: Int = 8) -> [DesktopDescriptor] {
        let stable = choices(descriptors).filter { $0.experimental != true }
        let ranked = stable.filter { $0.catalogRank != nil }
        return Array((ranked.isEmpty ? stable : ranked).prefix(limit))
    }

    /// The type whose own guide pairs a browser extension, read from what the descriptor declares.
    static func browserCapture(_ descriptors: [DesktopDescriptor]) -> DesktopDescriptor? {
        descriptors.first { SourceCompanionGuide.read($0)?.pairing?.deviceKind == "browser" }
    }

    static func group(_ descriptor: DesktopDescriptor) -> Group {
        if descriptor.experimental == true { return .experimental }
        if descriptor.hasCompanionGuide || descriptor.pushBased == true { return .apps }
        if descriptor.hasAuthFlow || descriptor.credentials != nil { return .accounts }
        return .thisMac
    }

    static func matches(_ descriptor: DesktopDescriptor, query: String) -> Bool {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return true }
        return [descriptor.name, descriptor.description, descriptor.provider?.name ?? ""]
            .contains { $0.localizedCaseInsensitiveContains(needle) }
    }
}

/// A searchable grid of every source type with its icon; types already added carry a check.
struct DesktopAddSourcePage: View {
    @Environment(DesktopStore.self) private var store
    @State private var query = ""
    @State private var chosen: DesktopDescriptor?
    @FocusState private var searchFocused: Bool

    init(query: String = "") {
        _query = State(initialValue: query)
    }

    private var visible: [DesktopDescriptor] {
        DesktopAddSourceCatalog.choices(store.descriptors).filter { DesktopAddSourceCatalog.matches($0, query: query) }
    }

    var body: some View {
        DesktopPage(title: "Add a source", subtitle: "Choose what Omnesis should collect. Your originals stay where they are.") {
            searchField
            if store.descriptors.isEmpty {
                DesktopStatusCard(
                    kind: .working,
                    title: "Finding available sources",
                    message: "They appear here as soon as Omnesis has finished starting."
                ).accessibilityIdentifier("add-source-loading")
            } else if visible.isEmpty {
                DesktopEmptyState(symbol: "magnifyingglass", title: "No source matches “\(query)”", message: "Try another name.")
            } else {
                ForEach(DesktopAddSourceCatalog.Group.allCases) { group in
                    let members = visible.filter { DesktopAddSourceCatalog.group($0) == group }
                    if !members.isEmpty {
                        DesktopSection(title: group.rawValue) {
                            DesktopTileGrid(minimum: 180) {
                                ForEach(members) { descriptor in tile(descriptor) }
                            }
                        }
                    }
                }
            }
        }
        .onAppear { searchFocused = true }
        .desktopPage(item: $chosen) { descriptor in
            if let api = store.api {
                SourceSetupView(flow: store.sourceDraft(descriptor, api: api)).environment(store).id(ObjectIdentifier(api))
            }
        }
    }

    private var searchField: some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            Image(systemName: "magnifyingglass").foregroundStyle(DesktopTheme.secondary).accessibilityHidden(true)
            TextField("Search sources", text: $query)
                .textFieldStyle(.plain).font(DesktopDesignTokens.Typography.body)
                .focused($searchFocused)
                .accessibilityIdentifier("add-source-search")
            if !query.isEmpty {
                Button { query = "" } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).foregroundStyle(DesktopTheme.decorative).accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).frame(height: 36)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium)
            .strokeBorder(searchFocused ? DesktopTheme.accent : DesktopTheme.border, lineWidth: searchFocused ? 1.5 : 1))
    }

    private func tile(_ descriptor: DesktopDescriptor) -> some View {
        let added = store.sources.filter { $0.type == descriptor.id && $0.archived != true }.count
        let detail = added > 1 ? "\(added) accounts added" : added == 1 ? "Added" : descriptor.provider?.name ?? descriptor.description
        return DesktopIconTile(title: descriptor.name, detail: detail, art: descriptor.art, selected: added > 0) {
            chosen = descriptor
        }
        .accessibilityIdentifier("add-source-\(descriptor.id)")
        .accessibilityLabel(added > 0 ? "\(descriptor.name), added" : descriptor.name)
    }
}
