// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// How a document connects to the rest of the library, in two views as on the portal: the
/// connections grouped by kind (the analytics row it describes, its files, the documents it links
/// to and that link to it, near-duplicates, outside links), or the connected documents in date order.
struct DesktopDocumentConnections: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let content: DesktopDocumentContent
    let attachmentInfos: [DesktopAttachmentInfo]
    var context: DesktopAPIContext?
    let loadMore: @MainActor (DesktopDocumentPagedList) async throws -> Void
    @State private var tab = Tab.kinds

    static func relationship(_ kind: String) -> String? {
        guard kind != "references", !kind.isEmpty else { return nil }
        let words = kind.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    enum Tab: Hashable { case kinds, timeline }

    static func hasEdges(_ content: DesktopDocumentContent, attachmentInfos: [DesktopAttachmentInfo]) -> Bool {
        !content.boundRows.isEmpty || !attachmentInfos.isEmpty || !content.outbound.isEmpty || !content.inbound.isEmpty
            || !content.similar.isEmpty || content.inboundPage?.hasMore == true || content.outboundPage?.hasMore == true
            || content.similarCursor != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Picker("Show", selection: $tab) {
                Text("By kind").tag(Tab.kinds)
                Text("Timeline").tag(Tab.timeline)
            }
            .pickerStyle(.segmented).labelsHidden()
            .accessibilityIdentifier("document-connections-view")
            switch tab {
            case .kinds:
                Group { kinds }.environment(
                    \.documentPictures,
                    DocumentPictures(outbound: content.outbound, inbound: content.inbound, similar: content.similar)
                )
            case .timeline:
                DesktopDocumentTimeline(documentId: content.document.id, context: context)
            }
        }
    }

    @ViewBuilder private var kinds: some View {
        if !content.boundRows.isEmpty {
            group("Same record", hint: "the analytics row this document describes") {
                ForEach(content.boundRows) { vertex in
                    VStack(alignment: .leading, spacing: 2) {
                        Label(vertex.tableLabel, systemImage: "tablecells").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        Text(Self.rowSummary(vertex)).font(DesktopDesignTokens.Typography.caption)
                            .foregroundStyle(DesktopTheme.secondary).lineLimit(3)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        if !attachmentInfos.isEmpty {
            group("Contains", hint: "its files") {
                ForEach(Array(DesktopDocumentFacts.attachmentRows(infos: attachmentInfos, children: content.attachments).enumerated()),
                        id: \.offset) { _, row in
                    attachmentRow(row.info, child: row.child)
                }
            }
        }
        let linked = content.linkedDocuments
        if !linked.isEmpty {
            group("Links to", hint: "documents this one references") {
                ForEach(linked) { ref in
                    documentRow(id: ref.targetDocId ?? "", title: ref.targetTitle, sourceId: ref.targetSourceId,
                                extra: Self.relationship(ref.linkType))
                }
            }
        }
        if !content.inbound.isEmpty || content.inboundPage?.hasMore == true {
            group("Linked from", hint: "documents that reference this one") {
                ForEach(content.inbound) { ref in
                    documentRow(id: ref.sourceDocId, title: ref.sourceTitle, sourceId: ref.sourceSourceId,
                                extra: Self.relationship(ref.linkType))
                }
                if content.inboundPage?.hasMore == true {
                    DesktopActionButton(title: "Load More", workingTitle: "Loading…") { try await loadMore(.inbound) }
                        .accessibilityIdentifier("document-more-inbound")
                }
            }
        }
        if !content.similar.isEmpty || content.similarCursor != nil {
            group("Similar", hint: "near-duplicates") {
                ForEach(content.similar) { edge in
                    documentRow(id: edge.otherDocId, title: edge.otherTitle, sourceId: edge.otherSourceId,
                                extra: "\(Int((edge.jaccard * 100).rounded()))% similar")
                }
                if content.similarCursor != nil {
                    DesktopActionButton(title: "Load More", workingTitle: "Loading…") { try await loadMore(.similar) }
                        .accessibilityIdentifier("document-more-similar")
                }
            }
        }
        let external = content.externalLinks
        if !external.isEmpty {
            group("Outside links", hint: "addresses not in your library") {
                ForEach(external) { ref in externalRow(ref) }
            }
        }
        if content.outboundPage?.hasMore == true {
            DesktopActionButton(title: "Load More Links", workingTitle: "Loading…") { try await loadMore(.outbound) }
                .accessibilityIdentifier("document-more-outbound")
        }
    }

    private func group(_ title: String, hint: String, @ViewBuilder rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(title).font(DesktopDesignTokens.Typography.caption.weight(.semibold))
                Text(hint).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.tertiary).lineLimit(1)
            }
            .accessibilityAddTraits(.isHeader)
            rows()
        }
    }

    private func documentRow(id: String, title: String?, sourceId: String?, extra: String?) -> some View {
        let source = sourceId.map { store.sourceIdentity($0) }
        let name = title.flatMap { $0.isEmpty ? nil : $0 } ?? String(id.prefix(12))
        return Button {
            navigator?.open(.document(DesktopDocumentSelection(id: id, title: name, originalURL: nil)))
        } label: {
            HStack(alignment: .top, spacing: 8) {
                DesktopDocumentIcon(documentId: id, context: context, size: 16, pictureSize: 28) {
                    DesktopIdentityIcon(art: source?.art ?? DesktopIdentityArt(symbol: "doc.text"), size: 16)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(name).font(DesktopDesignTokens.Typography.secondary).lineLimit(2)
                    let detail = [source?.name, extra].compactMap { $0 }.joined(separator: " · ")
                    if !detail.isEmpty {
                        Text(detail).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
        .accessibilityIdentifier("document-connection-" + id)
    }

    @ViewBuilder private func attachmentRow(_ info: DesktopAttachmentInfo, child: DocumentAttachment?) -> some View {
        let detail = [info.size.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) },
                      info.status(hasDocument: child != nil)].compactMap { $0 }.joined(separator: " · ")
        let label = HStack(alignment: .top, spacing: 8) {
            DesktopPreviewThumbnail(preview: child?.preview, context: context, width: 32, height: 32) {
                Image(systemName: DesktopAttachmentStrip.symbol(info.mimeType)).frame(width: 16).foregroundStyle(DesktopTheme.secondary)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(info.filename).font(DesktopDesignTokens.Typography.secondary).lineLimit(2)
                Text(detail).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
            }
            Spacer(minLength: 0)
        }.contentShape(Rectangle())
        if let child {
            Button {
                navigator?.open(.document(DesktopDocumentSelection(id: child.id, title: child.title, originalURL: nil)))
            } label: { label }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
        } else if info.reason == "reference-only", let address = info.url, let url = URL(string: address),
                  DesktopAnswerBlock.allowsLink(url) {
            Link(destination: url) { label }.buttonStyle(.plain).foregroundStyle(DesktopTheme.ink).help(address)
        } else {
            label
        }
    }

    @ViewBuilder private func externalRow(_ ref: OutboundRef) -> some View {
        let isAddress = ref.linkType.isEmpty || ref.linkType == "url"
        if isAddress, let url = URL(string: ref.rawTarget), DesktopAnswerBlock.allowsLink(url) {
            Link(destination: url) {
                Text(ref.rawTarget).font(DesktopDesignTokens.Typography.secondary).lineLimit(1).truncationMode(.middle)
            }
            .help(ref.rawTarget)
        } else {
            VStack(alignment: .leading, spacing: 1) {
                Text(ref.rawTarget).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .lineLimit(1).truncationMode(.middle)
                Text(isAddress ? "Can’t be opened" : "\(ref.linkType) · not in your library yet")
                    .font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.tertiary)
            }
            .help(ref.rawTarget)
        }
    }

    /// A few of the row's fields, as "column: value", leaving out its key.
    static func rowSummary(_ vertex: GraphVertex) -> String {
        let fields = (vertex.row ?? [:]).filter { $0.key != "id" }.sorted { $0.key < $1.key }.prefix(4)
        return fields.map { "\($0.key): \(Self.cell($0.value))" }.joined(separator: " · ")
    }

    private static func cell(_ value: JSONValue) -> String {
        let text: String = switch value {
        case .null: "—"
        case .string(let string): string
        case .int(let number): String(number)
        case .double(let number): number.rounded() == number && abs(number) < 1e15 ? String(Int64(number)) : String(number)
        case .bool(let flag): flag ? "true" : "false"
        case .array(let items): "\(items.count) items"
        case .object(let object): "\(object.count) fields"
        }
        return text.count > 28 ? String(text.prefix(27)) + "…" : text
    }
}

/// The documents connected to this one in date order, under day headings; each opens on its own page.
struct DesktopDocumentTimeline: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let documentId: String
    var context: DesktopAPIContext?
    @State private var trail: DocumentEventTrail?
    @State private var failure: String?

    var body: some View {
        Group {
            if let failure {
                Text(failure).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            } else if let trail {
                if trail.events.isEmpty {
                    Text("Nothing is connected to this document in time yet.")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                } else {
                    events(trail.events)
                }
            } else {
                DesktopLoadingRows(count: 3, style: .compact).accessibilityLabel("Building the timeline…")
            }
        }
        .accessibilityIdentifier("document-timeline")
        .task(id: documentId) {
            guard let context, trail == nil else { return }
            do {
                trail = try await context.perform { api in try await DesktopDocumentLoader.trail(id: documentId, api: api) }
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                failure = DesktopPlainFailure.message(error, fallback: "The timeline could not be built.")
            }
        }
    }

    private func events(_ events: [AgentTrailEvent]) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            ForEach(Array(events.enumerated()), id: \.element.eventId) { index, event in
                let day = DesktopFriendlyDate.parse(event.at).map { DesktopFriendlyDate.day($0) }
                let previous = index > 0 ? DesktopFriendlyDate.parse(events[index - 1].at).map { DesktopFriendlyDate.day($0) } : nil
                if index == 0 || day != previous {
                    Text(day ?? "Undated").font(.system(size: 10, weight: .semibold)).tracking(0.6)
                        .foregroundStyle(DesktopTheme.tertiary).padding(.top, index == 0 ? 0 : 4)
                        .accessibilityAddTraits(.isHeader)
                }
                row(event)
            }
        }
        .documentPictures(for: events.compactMap(\.openedDocumentId), context: context)
    }

    @ViewBuilder private func row(_ event: AgentTrailEvent) -> some View {
        let source = event.eventSourceId.map { store.sourceIdentity($0) }
        let title = event.doc?.title ?? event.record?.title ?? "Untitled"
        let opens = event.openedDocumentId
        let label = HStack(alignment: .top, spacing: 8) {
            DesktopDocumentIcon(documentId: event.openedDocumentId, context: context, size: 16, pictureSize: 28) {
                DesktopIdentityIcon(art: source?.art ?? DesktopIdentityArt(symbol: "doc.text"), size: 16)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(DesktopDesignTokens.Typography.secondary.weight(event.kind == "seed" ? .semibold : .regular))
                    .lineLimit(2)
                let time = DesktopFriendlyDate.parse(event.at).map { $0.formatted(date: .omitted, time: .shortened) }
                let detail = [source?.name, time].compactMap { $0 }.joined(separator: " · ")
                if !detail.isEmpty {
                    Text(detail).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                }
            }
            Spacer(minLength: 0)
        }.contentShape(Rectangle())
        if let opens, opens != documentId {
            Button {
                navigator?.open(.document(DesktopDocumentSelection(id: opens, title: title, originalURL: nil)))
            } label: { label }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
        } else {
            label
        }
    }
}
