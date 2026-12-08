// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

struct DesktopDocumentSelection: Identifiable, Hashable {
    let id: String
    let title: String
    let originalURL: URL?
}

/// Everything the reader shows about one document, loaded together.
struct DesktopDocumentContent {
    var document: DocumentDetail
    var people: [PersonMention] = []
    var attachments: [DocumentAttachment] = []
}

private struct DesktopDocumentRequest: Equatable {
    let id: String
    let api: ObjectIdentifier?
}

/// The document reader: a full page in the window with the source, title, people and date on top,
/// the readable body, its attachments and, where the source allows it, Delete.
struct DesktopDocumentView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let selection: DesktopDocumentSelection
    var context: DesktopAPIContext?
    @State private var content: DesktopDocumentContent?
    @State private var error: String?
    @State private var loading = false
    @State private var confirmDelete = false
    @State private var deleting = false
    @State private var deleteFailure: String?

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
        let link = document.flatMap { $0.appUrl ?? $0.sourceUrl }.flatMap(URL.init(string:)) ?? selection.originalURL
        return link.flatMap { DesktopAnswerBlock.allowsLink($0) ? $0 : nil }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                header
                if deleting {
                    Label { Text("Deleting…") } icon: { ProgressView().controlSize(.small) }
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .accessibilityIdentifier("document-deleting")
                }
                if let deleteFailure { DesktopInlineFailure(message: deleteFailure) }
                if loading, content == nil {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(0 ..< 6, id: \.self) { index in
                            RoundedRectangle(cornerRadius: 3).fill(DesktopTheme.selected)
                                .frame(maxWidth: index == 5 ? 260 : .infinity).frame(height: 10)
                        }
                    }
                    .accessibilityElement().accessibilityLabel("Opening the source document…")
                    .accessibilityIdentifier("chat-document-loading")
                }
                if let error {
                    DesktopStatusCard(kind: .attention, title: error).accessibilityIdentifier("chat-document-error")
                }
                if let content {
                    if !content.people.isEmpty { peopleStrip(content.people) }
                    DesktopAnswerText(text: content.document.content.isEmpty ? "This document has no text." : content.document.content)
                        .font(DesktopDesignTokens.Typography.body).lineSpacing(3)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        // One group for the whole body, with each heading and paragraph still read on its own.
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("chat-document-content")
                    if !content.attachments.isEmpty { attachments(content.attachments) }
                }
            }
            .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
            .padding(.top, DesktopDesignTokens.Space.section)
            .padding(.bottom, DesktopDesignTokens.Layout.wideMargin)
            .frame(maxWidth: .infinity)
        }
        .background(DesktopTheme.canvas)
        .navigationTitle(document?.title ?? selection.title)
        .toolbar {
            if document != nil, document?.isInternal != true {
                Menu {
                    Button("Delete…", systemImage: "trash", role: .destructive) { confirmDelete = true }
                } label: { Image(systemName: "ellipsis.circle") }
                    .disabled(deleting).help("More").accessibilityLabel("More actions")
                    .accessibilityIdentifier("document-more")
            }
        }
        .confirmationDialog("Delete “\(document?.title ?? selection.title)”?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete for good", role: .destructive) { delete(keepCopy: false) }
            Button("Delete only this copy", role: .destructive) { delete(keepCopy: true) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("“For good” keeps it from coming back the next time this source updates. “Only this copy” removes it now, but it may come back.")
        }
        .task(id: DesktopDocumentRequest(id: selection.id, api: context.map { ObjectIdentifier($0.api) })) { await load() }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: DesktopDesignTokens.Space.regular) {
            DesktopIdentityIcon(art: source?.art ?? DesktopIdentityArt(symbol: "doc.text"), size: 40)
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text(document?.title ?? selection.title).font(DesktopDesignTokens.Typography.pageTitle)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("chat-document-title")
                if let line = metadataLine {
                    Text(line).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.regular)
            if document != nil, let originalURL {
                Link(destination: originalURL) {
                    Label(source.map { "Open in \($0.name)" } ?? "Open original", systemImage: "arrow.up.forward.app")
                        .font(DesktopDesignTokens.Typography.button)
                        .padding(.horizontal, DesktopDesignTokens.Control.horizontalPadding).frame(height: DesktopDesignTokens.Control.height)
                        .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control))
                        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control).strokeBorder(DesktopTheme.border))
                }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink).fixedSize()
                .accessibilityIdentifier("chat-document-original")
            }
        }
    }

    private var metadataLine: String? {
        guard let document else { return nil }
        let date = DesktopFriendlyDate.parse(document.sourceCreatedAt)
            .map { $0.formatted(date: .long, time: .shortened) }
        let parts = [source?.name, date].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func peopleStrip(_ people: [PersonMention]) -> some View {
        DesktopFlowLayout(spacing: 6) {
            ForEach(people, id: \.self) { person in
                Button {
                    navigator?.open(.person(DesktopPersonSelection(id: person.personId, name: person.displayName)))
                } label: {
                    HStack(spacing: 6) {
                        DesktopAvatar(name: person.displayName, size: 20)
                        Text(person.displayName).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        if let role = Self.roleLabel(person.role) {
                            Text(role).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                        }
                    }
                    .padding(.leading, 3).padding(.trailing, 10).frame(height: 26)
                    .background(DesktopTheme.elevated, in: Capsule())
                    .overlay(Capsule().strokeBorder(DesktopTheme.border))
                }
                .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
                .accessibilityLabel("\(person.displayName), \(Self.roleLabel(person.role) ?? "mentioned")")
                .accessibilityIdentifier("document-person-" + person.personId)
            }
        }
    }

    static func roleLabel(_ role: String) -> String? {
        switch role {
        case "from", "author", "sender", "organizer": "From"
        case "to", "recipient": "To"
        case "cc": "Cc"
        case "attendee", "participant": "With"
        default: nil
        }
    }

    private func attachments(_ items: [DocumentAttachment]) -> some View {
        DesktopSection(title: items.count == 1 ? "Attachment" : "\(items.count) attachments") {
            DesktopRowList(items: items) { attachment in
                DesktopListRow(
                    title: attachment.title.isEmpty ? "Attachment" : attachment.title,
                    detail: Self.attachmentDetail(attachment),
                    art: DesktopIdentityArt(symbol: Self.attachmentSymbol(attachment.mimeType)),
                    action: {
                        navigator?.open(.document(DesktopDocumentSelection(
                            id: attachment.id,
                            title: attachment.title,
                            originalURL: (attachment.appUrl ?? attachment.sourceUrl).flatMap(URL.init(string:))
                        )))
                    }
                )
            }
        }
    }

    static func attachmentDetail(_ attachment: DocumentAttachment) -> String? {
        var parts: [String] = []
        if let mime = attachment.mimeType, let kind = mime.split(separator: "/").last {
            let label = String(kind).uppercased()
            parts.append(label.count <= 4 ? label : "File")
        }
        if let pages = attachment.pages { parts.append(pages == 1 ? "1 page" : "\(pages) pages") }
        if let size = attachment.sizeBytes { parts.append(ByteCountFormatter.string(fromByteCount: size, countStyle: .file)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    static func attachmentSymbol(_ mime: String?) -> String {
        guard let mime else { return "paperclip" }
        if mime.hasPrefix("image/") { return "photo" }
        if mime == "application/pdf" { return "doc.richtext" }
        if mime.hasPrefix("audio/") { return "waveform" }
        if mime.hasPrefix("video/") { return "film" }
        if mime.contains("sheet") || mime.contains("csv") || mime.contains("excel") { return "tablecells" }
        return "doc.text"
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
            let loaded = try await context.perform { api in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                async let detail = client.getDocument(id: selection.id)
                async let people = try? client.getDocumentPeople(id: selection.id)
                async let attachments = try? client.getDocumentAttachments(id: selection.id)
                let loadedDetail = try await detail
                let loadedPeople = await people
                let loadedAttachments = await attachments
                return DesktopDocumentContent(document: loadedDetail, people: loadedPeople ?? [], attachments: loadedAttachments ?? [])
            }
            guard !Task.isCancelled, context.isCurrent else { return }
            guard loaded.document.id == selection.id else {
                error = "This document could not be opened. Go back and try again."
                return
            }
            content = loaded
        } catch {
            guard !DesktopPlainFailure.isCancellation(error), context.isCurrent, !Task.isCancelled else { return }
            self.error = DesktopPlainFailure.message(
                error,
                fallback: "This document could not be opened. It may have been removed."
            )
        }
    }

    private func delete(keepCopy: Bool) {
        guard let context, let document, !deleting else { return }
        deleting = true
        deleteFailure = nil
        context.run { scope in
            defer { deleting = false }
            do {
                try await scope.perform { api in
                    let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
                    try await client.deleteDocument(id: document.id, keepCopy: keepCopy)
                }
                navigator?.close(.document(selection))
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                deleteFailure = DesktopPlainFailure.message(error, fallback: "This document could not be deleted. Try again.")
            }
        }
    }
}
