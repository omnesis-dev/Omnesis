// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Which of a person's documents show: those from one source, and those where they had one role.
struct DesktopPersonDocumentFilter: Equatable {
    var sourceType: String?
    var role: String?

    func matches(_ document: DesktopPersonDocument, sourceType type: (String) -> String) -> Bool {
        if let sourceType, document.sourceId.map(type) != sourceType { return false }
        if let role, !document.roles.contains(role) { return false }
        return true
    }

    /// The roles a filter can choose from, in the order people read them.
    static func roles(_ documents: [DesktopPersonDocument]) -> [String] {
        Array(Set(documents.flatMap(\.roles))).sorted(by: DesktopPersonRole.compare)
    }
}

/// A person's documents with what each is, their role on it and who else is on it, filtered by
/// source and by role. Fetch another page only when scrolling brings the footer into view.
struct DesktopPersonDocumentsSection: View {
    @Environment(DesktopStore.self) private var store
    let person: PersonDetail
    let documents: [DesktopPersonDocument]
    let loaded: Bool
    let hasMore: Bool
    var loadingMore = false
    var failure: String?
    let open: (DesktopPersonDocument) -> Void
    let openPerson: (String, String) -> Void
    let loadMore: () -> Void
    @State private var filter = DesktopPersonDocumentFilter()

    enum FooterPosition: Equatable {
        case unknown, below, visible

        static func reachedBottom(from old: Self, to new: Self) -> Bool {
            old == .below && new == .visible
        }
    }

    var body: some View {
        let documents = kept
        let shown = documents.filter { filter.matches($0, sourceType: sourceType) }
        DesktopSection(title: title(shown.count)) {
            if documents.isEmpty {
                if let failure {
                    tryAgain(failure)
                } else if loaded {
                    Text(person.isSelf ? "No documents mention you yet." : "No documents mention \(person.canonicalName) yet.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                } else {
                    DesktopLoadingRows(count: 3)
                }
            } else {
                filters
                if shown.isEmpty {
                    Text("None of the documents loaded so far match.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                } else {
                    DesktopRowGroup {
                        LazyVStack(spacing: 0) {
                            ForEach(shown) { document in
                                VStack(spacing: 0) {
                                    row(document)
                                    if document.id != shown.last?.id { DesktopRowSeparator() }
                                }
                            }
                        }
                    }
                    .documentPictures(known: DocumentPictures(previews: Dictionary(
                        shown.compactMap { document in document.preview.map { (document.id, $0) } }, uniquingKeysWith: { first, _ in first }
                    )))
                }
                if let failure {
                    tryAgain(failure)
                } else if hasMore {
                    Group {
                        if loadingMore {
                            DesktopLoadingRows(count: 2)
                        } else {
                            Button("Load More Documents", action: loadMore).buttonStyle(DesktopButtonStyle())
                                .accessibilityIdentifier("person-documents-more")
                        }
                    }
                    .onGeometryChange(for: FooterPosition.self) { geometry in
                        guard let viewport = geometry.bounds(of: .scrollView), viewport.height > 0 else { return .unknown }
                        return viewport.maxY < 0 ? .below : .visible
                    } action: { position in
                        if FooterPosition.reachedBottom(from: footer, to: position), !loadingMore { loadMore() }
                        footer = position
                    }
                }
            }
        }
        .accessibilityIdentifier("person-documents")
    }

    @State private var footer: FooterPosition = .unknown

    private var kept: [DesktopPersonDocument] {
        documents.filter { !store.deletedDocuments.contains($0.id) }
    }

    private func tryAgain(_ failure: String) -> some View {
        DesktopInlineFailure(message: failure, retryTitle: "Try Again", retry: loadMore)
            .accessibilityIdentifier("person-documents-failure")
    }

    private func title(_ shown: Int) -> String {
        let documents = kept
        guard !documents.isEmpty else { return "Documents" }
        if filter == DesktopPersonDocumentFilter() { return "Documents (\(documents.count.formatted())\(hasMore ? "+" : ""))" }
        return "Documents (\(shown.formatted()) of \(documents.count.formatted())\(hasMore ? "+" : ""))"
    }

    private func sourceType(_ sourceId: String) -> String {
        store.sourceIdentity(sourceId).type
    }

    @ViewBuilder private var filters: some View {
        let sources = Self.sources(documents, source: { store.sourceIdentity($0) })
        let roles = DesktopPersonDocumentFilter.roles(documents)
        if sources.count > 1 || roles.count > 1 {
            DesktopFlowLayout(spacing: DesktopDesignTokens.Space.small) {
                if sources.count > 1 {
                    DesktopFilterChip(title: "All sources", symbol: "tray.2", selected: filter.sourceType == nil) { filter.sourceType = nil }
                    ForEach(sources, id: \.type) { source in
                        DesktopFilterChip(title: source.name, art: source.art, selected: filter.sourceType == source.type) {
                            filter.sourceType = filter.sourceType == source.type ? nil : source.type
                        }
                    }
                }
                if roles.count > 1 {
                    DesktopFilterChip(title: "Any role", symbol: "person", selected: filter.role == nil) { filter.role = nil }
                    ForEach(roles, id: \.self) { role in
                        DesktopFilterChip(title: DesktopPersonRole.label(role), selected: filter.role == role) {
                            filter.role = filter.role == role ? nil : role
                        }
                    }
                }
            }
            .accessibilityIdentifier("person-document-filters")
        }
    }

    static func sources(_ documents: [DesktopPersonDocument], source: (String) -> DesktopSourceIdentity) -> [DesktopSourceIdentity] {
        var seen = Set<String>()
        var resolved = Set<String>()
        return documents.compactMap(\.sourceId).filter { resolved.insert($0).inserted }.map(source).filter { seen.insert($0.type).inserted }
    }

    /// "Mail · Email · Sender, Recipient · 4 Mar 2026".
    static func detail(_ document: DesktopPersonDocument, sourceName: String?) -> String {
        let type = DesktopDocumentInspector.typeLabel(document.documentType, title: document.title)
        let roles = document.roles.sorted(by: DesktopPersonRole.compare).map(DesktopPersonRole.label).joined(separator: ", ")
        let date = DesktopFriendlyDate.short(DesktopFriendlyDate.parse(document.createdAt))
        return [sourceName, type, roles.isEmpty ? nil : roles, date].compactMap { $0 }.joined(separator: " · ")
    }

    private func row(_ document: DesktopPersonDocument) -> some View {
        let source = document.sourceId.map { store.sourceIdentity($0) }
        return DesktopListRow(
            title: document.title, detail: Self.detail(document, sourceName: source?.name),
            art: source?.art ?? DesktopIdentityArt(symbol: "doc.text"), documentId: document.id, action: { open(document) }
        ) {
            DesktopPersonBubbles(people: document.others, total: document.peopleTotal, open: openPerson)
        }
        .accessibilityIdentifier("person-document-" + document.id)
    }
}

/// Up to three small avatars of the other people on a document, and how many more there are.
struct DesktopPersonBubbles: View {
    let people: [DesktopDocumentPeopleSummary.Person]
    let total: Int
    let open: (String, String) -> Void

    var body: some View {
        if !people.isEmpty {
            HStack(spacing: -6) {
                ForEach(people.prefix(3), id: \.personId) { person in
                    Button { open(person.personId, person.canonicalName) } label: {
                        DesktopAvatar(name: person.canonicalName, size: 20, highlighted: person.isSelf)
                            .overlay(Circle().strokeBorder(DesktopTheme.surface, lineWidth: 1.5))
                    }
                    .buttonStyle(.plain)
                    .help(person.isSelf ? "\(person.canonicalName) (you)" : person.canonicalName)
                    .accessibilityLabel("Open \(person.canonicalName)")
                }
                if let more = Self.more(shown: min(people.count, 3), total: total) {
                    Text(more).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                        .padding(.leading, 10)
                }
            }
        }
    }

    /// "+4" for the people beyond those shown, nil when everyone is shown.
    static func more(shown: Int, total: Int) -> String? {
        total > shown ? "+\(total - shown)" : nil
    }
}
