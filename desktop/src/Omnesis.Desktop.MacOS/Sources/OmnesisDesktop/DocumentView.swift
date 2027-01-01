// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Omnesis
import SwiftUI

struct DesktopDocumentSelection: Identifiable, Hashable {
    let id: String
    let title: String
    let originalURL: URL?
    var itemId: String?
}

private struct DesktopDocumentRequest: Equatable {
    let id: String
    let itemId: String?
    let api: ObjectIdentifier?
    let attempt: Int
}

/// Where the inspector goes: beside the text on a wide page, under it on a narrow one.
enum DesktopDocumentLayout {
    static let inspectorWidth: CGFloat = 300
    /// The narrowest page that still fits a readable text column beside the inspector.
    static let wideThreshold: CGFloat = 880

    static func isWide(_ width: CGFloat) -> Bool {
        width >= wideThreshold
    }
}

/// The notes source: its day documents are generated, so they are managed in Notes, never deleted.
let desktopNotesSourceId = "omnesis-notes"

/// The document reader: the source, title and date on top, the preview, files and readable text,
/// and an inspector with everything the library knows about the document and how it connects to
/// the rest; beside the text on a wide window, under it on a narrow one.
struct DesktopDocumentView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let selection: DesktopDocumentSelection
    var context: DesktopAPIContext?
    @State private var content: DesktopDocumentContent?
    @State private var error: String?
    @State private var loading = false
    @State private var attempt = 0
    @State private var confirmDelete = false
    @State private var flagging = false
    @State private var width: CGFloat = 0
    @StateObject private var actions = DesktopActionRunner()

    init(selection: DesktopDocumentSelection, context: DesktopAPIContext? = nil, preloaded: DesktopDocumentContent? = nil) {
        self.selection = selection
        self.context = context
        _content = State(initialValue: preloaded)
    }

    private var document: DocumentDetail? {
        content?.document
    }

    private var source: DesktopSourceIdentity? {
        document.map { store.sourceIdentity($0.sourceId) }
    }

    private var originalURL: URL? {
        DesktopOpenInSourceIcon.url(appUrl: document?.appUrl, sourceUrl: document?.sourceUrl)
            ?? (document?.id == selection.id ? ItemAddress.original(selection.originalURL?.absoluteString) : nil)
    }

    private var title: String {
        guard let document else { return selection.title }
        return document.title.isEmpty ? "Untitled" : document.title
    }

    private var isNotes: Bool {
        document?.sourceId == desktopNotesSourceId
    }

    var body: some View {
        ScrollViewReader { proxy in reader(proxy) }
    }

    private func reader(_ proxy: ScrollViewProxy) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                header
                if case let .failed(message) = actions.phase("delete") { DesktopInlineFailure(message: message) }
                if loading, content == nil {
                    DesktopLoadingRows(count: 6, style: .detail)
                        .accessibilityLabel("Opening the source document…")
                        .accessibilityIdentifier("chat-document-loading")
                }
                if let error {
                    DesktopStatusCard(kind: .attention, title: error) {
                        Button("Try Again") { attempt += 1 }
                            .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("document-retry")
                    }
                    .accessibilityIdentifier("chat-document-error")
                }
                if let content {
                    if DesktopDocumentLayout.isWide(width) {
                        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.wide) {
                            bodyColumn(content, proxy: proxy).frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
                            inspector(content).frame(width: DesktopDocumentLayout.inspectorWidth)
                        }
                    } else {
                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                            bodyColumn(content, proxy: proxy)
                            inspector(content)
                        }
                    }
                }
            }
            .frame(
                maxWidth: DesktopDocumentLayout.isWide(width)
                    ? DesktopDesignTokens.Layout.readingWidth + DesktopDocumentLayout.inspectorWidth + DesktopDesignTokens.Space.wide
                    : DesktopDesignTokens.Layout.readingWidth,
                alignment: .leading
            )
            .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
            .padding(.top, DesktopDesignTokens.Space.section)
            .padding(.bottom, DesktopDesignTokens.Layout.wideMargin)
            .frame(maxWidth: .infinity)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .background(DesktopTheme.canvas)
        .navigationTitle(title)
        .toolbar { toolbar }
        .confirmationDialog("Delete “\(title)”?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete for Good", role: .destructive) { delete(keepCopy: false) }
            Button("Delete Only This Copy", role: .destructive) { delete(keepCopy: true) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("“For good” keeps it from coming back the next time this source updates. “Only this copy” removes it now, but it may come back.")
        }
        .sheet(isPresented: $flagging) {
            DesktopDeveloperNoteSheet(subject: title) { note in
                guard let context, let document else { return }
                try await context.perform { api in
                    try await DesktopDocumentLoader.flag(documentId: document.id, title: document.title, note: note, api: api)
                }
            }
        }
        .task(id: DesktopDocumentRequest(
            id: selection.id, itemId: selection.itemId, api: context.map(ObjectIdentifier.init), attempt: attempt
        )) { await load() }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if let document {
            ToolbarItem {
                if actions.isWorking("delete") {
                    DesktopActivityIndicator().controlSize(.small).help("Deleting…").accessibilityLabel("Deleting…")
                } else {
                    Menu {
                        Button("Copy Document ID", systemImage: "doc.on.doc") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(document.id, forType: .string)
                        }
                        if content?.developer == true {
                            Button("Flag for the Developer…", systemImage: "flag") { flagging = true }
                        }
                        if isNotes {
                            Divider()
                            Button("Manage Notes", systemImage: "note.text") { store.destination = .notes }
                        } else if !document.isInternal {
                            Divider()
                            Button("Delete…", systemImage: "trash", role: .destructive) { confirmDelete = true }
                        }
                    } label: { DesktopMoreIcon() }
                        .menuIndicator(.hidden)
                        .help("More").accessibilityLabel("More actions")
                        .accessibilityIdentifier("document-more")
                }
            }
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.regular) {
            DesktopIdentityIcon(art: source?.art ?? DesktopIdentityArt(symbol: "doc.text"), size: 40)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                DesktopTitleWithOpenInSource(
                    url: document == nil ? nil : originalURL, sourceName: source?.name, iconSize: 16, lift: 8,
                    identifier: "chat-document-original", open: { store.open($0) }
                ) {
                    Text(title)
                        .font(DesktopDesignTokens.Typography.pageTitle)
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("chat-document-title")
                }
                if let line = metadataLine {
                    Text(line).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .accessibilityIdentifier("document-metadata-line")
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var metadataLine: String? {
        guard let document else { return nil }
        let date = DesktopFriendlyDate.parse(document.sourceCreatedAt)
            .map { $0.formatted(date: .long, time: .shortened) }
        let type = DesktopDocumentInspector.typeLabel(document.documentType, title: document.title)
        let parts = [source?.name, type, date].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func bodyColumn(_ content: DesktopDocumentContent, proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if let preview = content.document.preview {
                DesktopDocumentPreviewImage(preview: preview, title: content.document.title, context: context)
            }
            if let caption = content.document.caption { DesktopImageDescription(caption: caption) }
            let files = DesktopDocumentFacts.orderedAttachments(content.attachments, infos: content.facts.attachmentInfos)
            if !files.isEmpty {
                DesktopAttachmentStrip(attachments: files, context: context) { attachment in
                    navigator?.open(.document(DesktopDocumentSelection(
                        id: attachment.id, title: attachment.title,
                        originalURL: DesktopOpenInSourceIcon.url(appUrl: attachment.appUrl, sourceUrl: attachment.sourceUrl)
                    )))
                }
            }
            DesktopDocumentBody(content: content, itemId: selection.itemId, proxy: proxy)
                .font(DesktopDesignTokens.Typography.body)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("chat-document-content")
        }
    }

    private func inspector(_ loaded: DesktopDocumentContent) -> some View {
        DesktopDocumentInspector(content: loaded, context: context, loading: loading) { list in
            guard let context else { return }
            let next = try await context.perform { api in try await DesktopDocumentLoader.loadMore(list, of: loaded, api: api) }
            guard next.document.id == content?.document.id else { return }
            content?.adopt(list, from: next)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("document-inspector")
    }

    private func load() async {
        error = nil
        guard let context, context.isCurrent else {
            if content == nil { error = "Reconnect to your library to read this document." }
            return
        }
        loading = true
        defer { loading = false }
        do {
            let record = try await context.perform { api in
                try await DesktopDocumentLoader.read(id: selection.id, itemId: selection.itemId, api: api)
            }
            guard !Task.isCancelled, context.isCurrent else { return }
            let first = DesktopDocumentContent(record: record)
            // Files take their place above the text, which would move the message the reader came for.
            if content == nil, selection.itemId == nil || first.facts.attachmentInfos.isEmpty { content = first }
            let whole = try await context.perform { api in try await DesktopDocumentLoader.surroundings(of: record, api: api) }
            guard !Task.isCancelled, context.isCurrent else { return }
            content = whole
        } catch {
            guard !DesktopPlainFailure.isCancellation(error), context.isCurrent, !Task.isCancelled else { return }
            self.error = DesktopPlainFailure.message(
                error,
                fallback: "This document could not be opened. It may have been removed."
            )
        }
    }

    private func delete(keepCopy: Bool) {
        guard let context, let document else { return }
        actions.run("delete") {
            do {
                try await context.perform { api in
                    let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                    _ = try await client.deleteDocument(id: document.id, keepCopy: keepCopy)
                }
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { throw CancellationError() }
                throw DesktopAPIError.message(DesktopPlainFailure.message(error, fallback: "This document could not be deleted. Try again."))
            }
            store.forgetDocument(document.id)
            navigator?.close(.document(selection))
        }
    }
}
