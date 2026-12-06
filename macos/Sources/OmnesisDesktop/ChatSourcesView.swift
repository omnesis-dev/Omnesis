// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// The documents and records the conversation's answers cite, each with its source's icon, its date and the
/// words quoted from it. Choosing a document opens it on its own page.
struct DesktopChatSourcesView: View {
    @Environment(AgentCoordinator.self) private var engine
    @Environment(DesktopSourceArtwork.self) private var artwork
    @Environment(AskNavigation.self) private var navigation
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Sources").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                    .accessibilityIdentifier("chat-sources-title").accessibilityAddTraits(.isHeader)
                let count = engine.citations.count + engine.recordCitations.count
                if count > 0 {
                    Text("\(count)").font(DesktopDesignTokens.Typography.caption.weight(.semibold)).monospacedDigit()
                        .foregroundStyle(DesktopTheme.secondary).padding(.horizontal, 6).padding(.vertical, 1)
                        .background(DesktopTheme.selected, in: Capsule())
                }
                Spacer()
                Button("Close sources", systemImage: "xmark", action: close).labelStyle(.iconOnly)
                    .buttonStyle(DesktopButtonStyle(iconOnly: true)).help("Close sources")
                    .accessibilityIdentifier("chat-sources-close")
            }.padding(.horizontal, DesktopDesignTokens.Space.large).padding(.vertical, DesktopDesignTokens.Space.medium)
            Divider()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(engine.citations) { citation in
                        documentRow(citation)
                        Divider().padding(.leading, 48)
                    }
                    ForEach(engine.recordCitations, id: \.recordKey) { record in
                        recordRow(record)
                        Divider().padding(.leading, 48)
                    }
                    if engine.citations.isEmpty, engine.recordCitations.isEmpty {
                        Text("Documents an answer cites appear here.")
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.tertiary)
                            .padding(DesktopDesignTokens.Space.large)
                    }
                }
            }
        }.background(DesktopTheme.panel)
    }

    private func documentRow(_ citation: AgentCitation) -> some View {
        let ref = citation.ref
        let quotes = citation.entries.compactMap(\.quote).filter { !$0.isEmpty }
        return Button { navigation.document = ref } label: {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                AskSourceIcon(sourceId: ref.sourceId, sourceType: ref.sourceType, size: 22)
                VStack(alignment: .leading, spacing: 4) {
                    Text(ref.title ?? "Document").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                        .foregroundStyle(DesktopTheme.ink).multilineTextAlignment(.leading).lineLimit(2)
                    Text(meta(sourceId: ref.sourceId, sourceType: ref.sourceType, milliseconds: ref.ts))
                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    if let note = citation.docNote, !note.isEmpty {
                        Text(note).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(3)
                    }
                    ForEach(quotes.prefix(2), id: \.self) { quote in
                        Text("“\(quote)”").font(DesktopDesignTokens.Typography.metadata).italic()
                            .foregroundStyle(DesktopTheme.secondary).lineLimit(3).multilineTextAlignment(.leading)
                    }
                    if quotes.isEmpty, let snippet = ref.snippet, !snippet.isEmpty {
                        Text(snippet).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
                            .lineLimit(2).multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DesktopDesignTokens.Space.large).padding(.vertical, DesktopDesignTokens.Space.medium)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-document-" + ref.documentId)
        .help("Read this document")
    }

    private func recordRow(_ record: AgentTrailRecord) -> some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
            AskSourceIcon(sourceId: record.sourceId, sourceType: record.sourceType, size: 22)
            VStack(alignment: .leading, spacing: 4) {
                Text(record.title).font(DesktopDesignTokens.Typography.secondary.weight(.semibold)).lineLimit(2)
                Text([record.tableDisplayName, Self.day(iso: record.semanticTime)].compactMap { $0 }.joined(separator: " · "))
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DesktopDesignTokens.Space.large).padding(.vertical, DesktopDesignTokens.Space.medium)
        .accessibilityElement(children: .combine)
    }

    private func meta(sourceId: String, sourceType: String, milliseconds: Double?) -> String {
        let date = milliseconds.map { Date(timeIntervalSince1970: $0 / 1000).formatted(date: .abbreviated, time: .omitted) }
        return [artwork.name(sourceId: sourceId, sourceType: sourceType), date].compactMap { $0 }.joined(separator: " · ")
    }

    private static func day(iso: String) -> String? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = parser.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        return date?.formatted(date: .abbreviated, time: .omitted)
    }
}
