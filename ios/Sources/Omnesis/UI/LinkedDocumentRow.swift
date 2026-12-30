// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A document linked to the one being inspected: its picture or its source's
/// icon, its title over one line about it, and the page it opens.
@available(iOS 17.0, *)
struct LinkedDocumentRow: View {
    @Environment(AppStore.self) private var store

    /// Nil for a link to something the gateway does not hold, which opens nothing.
    let documentId: String?
    let sourceId: String?
    let title: String?
    let facts: [String]
    /// How alike the two documents are, where that is why they are linked.
    var match: String?
    /// Whether an icon or a picture stands before the title.
    var showsIcon = true

    var body: some View {
        NavigationLink {
            DocumentDetailView(documentId: documentId ?? "", presetTitle: title)
        } label: {
            Group {
                if showsIcon { withIcon } else { withoutIcon }
            }
            .padding(.vertical, 8)
            .overlay(alignment: .bottom) {
                Rectangle().fill(Theme.borderLight).frame(height: 1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(documentId == nil)
    }

    private var withIcon: some View {
        HStack(spacing: 10) {
            DocumentIcon(documentId: documentId, sourceId: sourceId ?? "", store: store, size: 20, pictureSize: 34)
            VStack(alignment: .leading, spacing: 2) {
                titleLine
                factsLine
            }
            Spacer()
            if let match {
                Text(match).scaledFont(size: 11, weight: .semibold).foregroundStyle(Theme.accent)
            }
            chevron
        }
    }

    private var withoutIcon: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 8) {
                titleLine
                Spacer()
                chevron
            }
            factsLine
        }
    }

    private var titleLine: some View {
        Text(title.flatMap { $0.isEmpty ? nil : $0 } ?? "(untitled)")
            .scaledFont(size: 13, weight: .medium)
            .foregroundStyle(Theme.textPrimary)
            .lineLimit(1)
            .truncationMode(.middle)
    }

    @ViewBuilder
    private var factsLine: some View {
        if !facts.isEmpty {
            Text(facts.joined(separator: " · "))
                .scaledFont(size: 10)
                .foregroundStyle(Theme.textMuted)
        }
    }

    private var chevron: some View {
        Image(systemName: "chevron.right")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(Theme.textMuted)
    }
}

@available(iOS 17.0, *)
extension LinkedDocumentRow {
    init(_ ref: OutboundRef, store: AppStore) {
        let kind = ["references", "url"].contains(ref.linkType) ? nil : AgentTrailLinkFormat.name(ref.linkType)
        self.init(
            documentId: ref.targetDocId,
            sourceId: ref.targetSourceId,
            title: ref.targetTitle,
            facts: [ref.targetSourceId.map { store.sourceDisplayName(forType: sourceTypeFromId($0)) }, kind].compactMap(\.self),
            showsIcon: store.imageUnderstandingEnabled
        )
    }

    init(_ ref: InboundRef, store: AppStore) {
        self.init(
            documentId: ref.sourceDocId,
            sourceId: ref.sourceSourceId,
            title: ref.sourceTitle,
            facts: [store.sourceDisplayName(forType: sourceTypeFromId(ref.sourceSourceId))]
        )
    }

    init(_ edge: NearDupEdge, store: AppStore) {
        self.init(
            documentId: edge.otherDocId,
            sourceId: edge.otherSourceId,
            title: edge.otherTitle,
            facts: [store.sourceDisplayName(forType: sourceTypeFromId(edge.otherSourceId))],
            match: "\(Int((edge.jaccard * 100).rounded()))%"
        )
    }
}
#endif
