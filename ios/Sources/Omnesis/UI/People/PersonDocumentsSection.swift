// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The person's loaded documents, newest first, with chips to leave some out.
@available(iOS 17.0, *)
struct PersonDocumentsSection: View {
    @Environment(AppStore.self) private var store
    let docs: [PersonDocumentEntry]
    /// Each document's details, as they arrive.
    let previews: [String: DocumentDetail]
    /// Documents whose details could not be read.
    let missingPreviews: Set<String>
    let paging: CursorPagingState
    let loading: Bool
    let onLoadMore: () -> Void
    @State var filter = PersonDocumentFilter()

    private struct Row: Identifiable {
        let entry: PersonDocumentEntry
        let doc: DocumentDetail?
        var id: String {
            entry.id
        }
    }

    private var shown: [Row] {
        docs.map { Row(entry: $0, doc: previews[$0.id]) }
            .filter { filter.shows(sourceId: $0.doc?.sourceId, roles: $0.entry.roles) }
    }

    private var sourceIds: [String] {
        Set(docs.compactMap { previews[$0.id]?.sourceId }).sorted()
    }

    private var roles: [String] {
        Set(docs.flatMap(\.roles)).sorted()
    }

    private func countLabel(shown: Int) -> String? {
        guard !docs.isEmpty else { return nil }
        let total = pagingCountLabel(docs.count, countIsPartial: paging.countIsPartial)
        return filter.isActive ? String(localized: "\(shown.formatted()) of \(total)") : total
    }

    var body: some View {
        let shown = shown
        return VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            FlatSectionHeader(
                title: "Latest documents",
                trailing: countLabel(shown: shown.count)
            )
            PersonDocumentFilterRows(sourceIds: sourceIds, roles: roles, filter: $filter)
            if docs.isEmpty, !loading,
               !shouldShowPagedContent(itemCount: docs.count, paging: paging) {
                Text(String(localized: "No documents linked yet."))
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.textMuted)
                    .padding(.vertical, Theme.Spacing.sm)
            } else {
                VStack(spacing: 0) {
                    if shown.isEmpty, filter.isActive {
                        Text(String(localized: "No documents match the active filters."))
                            .scaledFont(size: 12)
                            .foregroundStyle(Theme.textMuted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, Theme.Spacing.sm)
                    }
                    ForEach(shown) { row in
                        NavigationLink {
                            DocumentDetailView(
                                documentId: row.id,
                                presetTitle: row.doc?.title
                            )
                        } label: {
                            documentRow(entry: row.entry, doc: row.doc)
                        }
                        .buttonStyle(.plain)
                        if row.id != shown.last?.id {
                            Divider().background(Theme.borderLight)
                        }
                    }
                    ListPagingFooter(
                        state: paging,
                        label: "Load more documents",
                        retry: onLoadMore
                    )
                }
            }
        }
    }

    private func documentRow(entry: PersonDocumentEntry, doc: DocumentDetail?) -> some View {
        HStack(alignment: .top, spacing: Theme.Spacing.sm) {
            if let doc {
                SourceIconView(sourceId: doc.sourceId, store: store, size: 22)
                    .padding(.top, 2)
            } else {
                Image(systemName: "doc.text")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.textMuted)
                    .frame(width: 22, height: 22)
            }
            VStack(alignment: .leading, spacing: 4) {
                let waitingForPreview = doc == nil && !missingPreviews.contains(entry.id)
                if waitingForPreview {
                    LoadingSkeleton(style: .compact, count: 1)
                } else {
                    Text(displayTitle(doc: doc))
                        .scaledFont(size: 13, weight: .medium)
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(2)
                }
                metaRow(doc: doc, roles: entry.roles)
            }
            Spacer(minLength: 8)
            if store.imageUnderstandingEnabled, let preview = doc?.preview {
                DocumentPreviewThumbnail(preview: preview, subject: DocumentPreviewSubject(documentType: doc?.documentType))
            }
            Image(systemName: "chevron.right")
                .font(.system(size: 11))
                .foregroundStyle(Theme.textMuted)
        }
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }

    private func displayTitle(doc: DocumentDetail?) -> String {
        guard let doc else { return "Document" }
        return doc.title.isEmpty ? "(untitled)" : doc.title
    }

    @ViewBuilder
    private func metaRow(doc: DocumentDetail?, roles: [String]) -> some View {
        let parts = metaParts(doc: doc, roles: roles)
        Text(parts.joined(separator: " · "))
            .scaledFont(size: 11)
            .foregroundStyle(Theme.textMuted)
            .lineLimit(1)
    }

    private func metaParts(doc: DocumentDetail?, roles: [String]) -> [String] {
        var parts: [String] = []
        if let doc {
            parts.append(store.sourceDisplayName(forType: sourceTypeFromId(doc.sourceId)))
            if let label = docTypeLabel(doc.documentType) { parts.append(label) }
            if let when = formatTimeAgo(doc.sourceCreatedAt) { parts.append(when) }
        }
        if !roles.isEmpty { parts.append(roles.map(\.capitalized).joined(separator: ", ")) }
        return parts
    }
}
#endif
