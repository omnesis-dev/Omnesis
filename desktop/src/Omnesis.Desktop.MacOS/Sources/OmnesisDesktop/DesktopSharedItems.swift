// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import SwiftUI

/// What came with a note from a phone's share sheet, and how far the library is with each item.
struct DesktopSharedReceipt: Decodable, Equatable {
    struct Item: Decodable, Equatable {
        let kind: String
        let name: String
        let status: String?
        var title: String?
        var text: String?
        var url: String?
        var mimeType: String?
        var size: Int64?
        var documentId: String?
        var enrich: String?
        var refreshState: String?
        /// The small copy of a shared picture, from a library that keeps one.
        var preview: DocumentPreview?
    }

    let status: String
    let items: [Item]

    var pictures: DocumentPictures {
        var previews: [String: DocumentPreview] = [:]
        for item in items {
            if let id = item.documentId, let preview = item.preview { previews[id] = preview }
        }
        return DocumentPictures(previews: previews)
    }
}

extension KeyedDecodingContainer {
    /// A picture this version cannot read is left out, and the items it came with are still shown.
    fileprivate func decodeIfPresent(_ type: DocumentPreview.Type, forKey key: Key) throws -> DocumentPreview? {
        try? decode(type, forKey: key)
    }
}

extension DesktopSharedReceipt.Item {
    var isPending: Bool { status == "pending" }

    var displayTitle: String {
        if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
        if kind == "text", let line = text?.split(whereSeparator: \.isNewline).first { return String(line.prefix(160)) }
        return name
    }

    /// The page a shared link leads to, when a browser can open it.
    var link: URL? {
        guard kind == "url", let target = url.flatMap(URL.init(string:)), target.host != nil,
              ["http", "https"].contains(target.scheme?.lowercased()) else { return nil }
        return target
    }

    /// "example.com" for a link, "PDF · 182 KB" for a file.
    var detail: String? {
        if kind == "url" { return link?.host }
        if kind == "text" { return "Quotation" }
        var parts: [String] = []
        let suffix = (name as NSString).pathExtension
        if !suffix.isEmpty, suffix.count <= 5 { parts.append(suffix.uppercased()) }
        if let size { parts.append(ByteCountFormatter.string(fromByteCount: size, countStyle: .file)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// What the library did with the item; nil once there is nothing to say.
    var progress: (kind: DesktopStatusKind, label: String)? {
        if isPending { return (.working, kind == "url" ? "Fetching content…" : "Processing…") }
        if refreshState == "failed" { return (.attention, "Refresh failed · Saved copy kept") }
        switch status {
        case nil, "ready":
            switch refreshState {
            case "updated": return (.ready, "Updated")
            case "unchanged": return (.ready, "No changes")
            default: return nil
            }
        case "partial": return (.attention, "Some text was unavailable")
        case "no-text": return (.off, "No text found")
        case "unavailable": return (.attention, "Text unavailable")
        case "blocked": return (.off, "Private or restricted link")
        default: return (.failed, "Couldn’t be processed")
        }
    }

    /// Reading the link again, or reading more of it, in the words for what is there now.
    var fetchTitle: String? {
        guard link != nil, !isPending, status != "blocked" else { return nil }
        switch enrich {
        case "off": return "Enrich Link"
        case "metadata": return "Fetch Full Content"
        default:
            let problem = progress?.kind == .attention || progress?.kind == .failed
            return problem ? "Try Again" : "Refresh Content"
        }
    }

    var symbol: String {
        switch kind {
        case "url": "link"
        case "text": "text.quote"
        default: DesktopAttachmentStrip.symbol(mimeType)
        }
    }
}

extension NoteEntry {
    var cameFromShareSheet: Bool { surface == "ios-share" || surface == "android-share" }

    /// What the person wrote. A library puts a placeholder in place of an annotation nobody wrote,
    /// which says nothing once the items themselves are shown.
    var annotation: String? {
        guard cameFromShareSheet else { return text }
        let placeholder = text.isEmpty || text.range(of: #"^Shared (item|\d+ items)$"#, options: .regularExpression) != nil
        return placeholder ? nil : text
    }
}

/// The items shared with one note, read from the library and followed while it works on them.
struct DesktopSharedItems: View {
    let noteID: String
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State private var receipt: DesktopSharedReceipt?
    @State private var unavailable = false
    @State private var fetching: Int?
    @State private var failed: Int?
    @State private var revision = 0

    init(noteID: String, context: DesktopAPIContext?, receipt: DesktopSharedReceipt? = nil) {
        self.noteID = noteID
        self.context = context
        _receipt = State(initialValue: receipt)
    }

    private struct Request: Equatable {
        let context: UInt64?
        let revision: Int
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if let items = receipt?.items {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in card(item, at: index) }
            }
            if unavailable {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    Label("Shared items couldn’t be loaded", systemImage: "paperclip")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    Button("Try Again") {
                        unavailable = false
                        revision += 1
                    }
                    .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("notes-shared-retry")
                }
            } else if receipt == nil {
                Label("Loading shared items…", systemImage: "paperclip")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
        }
        .documentPictures(known: receipt?.pictures ?? DocumentPictures())
        .task(id: Request(context: context?.id, revision: revision)) { await follow() }
    }

    private func card(_ item: DesktopSharedReceipt.Item, at index: Int) -> some View {
        let progress: (kind: DesktopStatusKind, label: String)? = fetching == index
            ? (.working, "Fetching content…")
            : failed == index ? (.failed, "Couldn’t be fetched") : item.progress
        return HStack(spacing: DesktopDesignTokens.Space.medium) {
            if let id = item.documentId, !id.isEmpty {
                Button {
                    navigator?.open(.document(DesktopDocumentSelection(id: id, title: item.displayTitle, originalURL: item.link)))
                } label: { heading(item) }
                    .buttonStyle(.plain).help("Open \(item.displayTitle)").accessibilityLabel("Open \(item.displayTitle)")
                    .accessibilityIdentifier("notes-shared-\(index)")
            } else {
                heading(item).accessibilityElement(children: .combine).accessibilityIdentifier("notes-shared-\(index)")
            }
            if let progress {
                DesktopStatusBadge(kind: progress.kind, label: progress.label, compact: true).fixedSize()
            }
            if let link = item.link {
                DesktopRowMenu(label: "Link actions") {
                    Button("Open Link") { store.openBrowser(link) }
                    if let title = item.fetchTitle {
                        Button(title) { fetch(index) }.disabled(fetching != nil || context == nil)
                    }
                }
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, DesktopDesignTokens.Space.small)
        .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
    }

    private func heading(_ item: DesktopSharedReceipt.Item) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            DesktopDocumentIcon(documentId: item.documentId, context: context, size: 28, pictureSize: 40) {
                Image(systemName: item.symbol).font(.system(size: 15)).foregroundStyle(DesktopTheme.accent).frame(width: 20)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(item.displayTitle).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.ink)
                    .lineLimit(2).multilineTextAlignment(.leading)
                if let detail = item.detail, detail != item.displayTitle {
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    private func fetch(_ index: Int) {
        guard fetching == nil else { return }
        fetching = index
        failed = nil
        context?.run { scope in
            do { try await scope.mutate("POST", "notes/share/\(noteID)/enrich", body: ["index": index, "enrich": "full"]) }
            catch { failed = index }
            fetching = nil
            revision += 1
        }
    }

    private func follow() async {
        guard let context else { return }
        while !Task.isCancelled, context.isCurrent {
            do {
                let next: DesktopSharedReceipt = try await context.request("GET", "notes/share/\(noteID)?summary=1")
                guard !Task.isCancelled else { return }
                receipt = next
                unavailable = false
                guard next.status == "pending" else { return }
                try await Task.sleep(for: .seconds(3))
            } catch {
                // Items already shown stay; a passing failure must not replace them.
                if !Task.isCancelled, context.isCurrent { unavailable = receipt == nil }
                guard receipt != nil, !Task.isCancelled else { return }
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
            }
        }
    }
}
