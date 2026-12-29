// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import QuickLook
import SwiftUI

/// The delivery log and the note use the same inline documents. The log
/// keeps its original owner even when the device pairs with another gateway.
struct ShareDetails: View {
    let entry: ShareOutbox.Entry
    @State var receipt: ShareReceipt?

    var body: some View {
        ScrollView {
            ShareAttachments(noteID: entry.noteId, receipt: $receipt, entry: entry)
                .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Shared items")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ShareAttachments: View {
    let noteID: String
    @Binding var receipt: ShareReceipt?
    @State var entry: ShareOutbox.Entry?
    @State private var original: URL?
    @State private var problem = false
    @State private var loaded = false
    @State private var failedIndex: Int?
    @State private var revision = 0
    @State private var operation: Operation?

    private enum Operation: Equatable {
        case fetch(Int, SharePreferences.Depth), original(Int)

        var index: Int {
            switch self {
            case .fetch(let index, _), .original(let index): index
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            if let items = receipt?.items {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    ShareAttachmentCard(
                        item: item,
                        working: operation?.index == index,
                        disabled: operation != nil,
                        failed: failedIndex == index,
                        enrich: { start(.fetch(index, item.actionDepth)) },
                        showOriginal: { start(.original(index)) }
                    )
                }
            }
            if problem {
                HStack(spacing: Theme.Spacing.md) {
                    Label("Shared items unavailable", systemImage: "paperclip")
                        .font(.subheadline).foregroundStyle(Theme.textSecondary)
                    Spacer()
                    Button("Retry") { revision += 1 }.frame(minHeight: Theme.tapTarget)
                }
            } else if receipt?.items?.isEmpty != false {
                ProgressView("Loading shared items…")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .quickLookPreview($original)
        .onChange(of: original) { old, _ in
            if let old { try? FileManager.default.removeItem(at: old) }
        }
        .onDisappear {
            operation = nil
            if let original { try? FileManager.default.removeItem(at: original) }
            original = nil
        }
        .task(id: revision) {
            if receipt != nil, !loaded { return }
            loaded = true
            await load(revision)
        }
    }

    private func start(_ operation: Operation) {
        guard self.operation == nil else { return }
        self.operation = operation
        failedIndex = nil
        revision += 1
    }

    private func openOriginal(_ index: Int, entry: ShareOutbox.Entry, client: ShareTransport) async throws {
        guard let items = receipt?.items, items.indices.contains(index), items[index].hasOriginal == true
        else { throw ShareError.invalidResponse }
        let bytes = try await client.original(entry, index: index)
        try Task.checkCancellation()
        let suffix = (items[index].name as NSString).pathExtension
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            .appendingPathExtension(suffix.allSatisfy(\.isLetter) && !suffix.isEmpty && suffix.count <= 10 ? suffix : "bin")
        try await Task.detached { try bytes.write(to: path, options: .completeFileProtection) }.value
        if Task.isCancelled {
            try? FileManager.default.removeItem(at: path)
            return
        }
        original = path
    }

    private func load(_ request: Int) async {
        problem = false
        if entry == nil { entry = ShareOutbox.Entry.history(id: noteID) }
        guard let entry, let access = ShareAccess.current else {
            problem = true
            operation = nil
            return
        }
        let client = ShareTransport(access: access)
        let action = operation
        defer { if request == revision { operation = nil } }
        do {
            switch action {
            case .original(let index):
                try await openOriginal(index, entry: entry, client: client)
            case .fetch(let index, let depth):
                try await client.enrich(entry, index: index, depth: depth)
            case nil: break
            }
            repeat {
                let result = try await client.receipt(entry, summary: true)
                guard request == revision else { return }
                guard let items = result.items, !items.isEmpty else { throw ShareError.invalidResponse }
                receipt = result
                if let action, !items.indices.contains(action.index) || items[action.index].status != "pending" { operation = nil }
                if result.status != "pending" { return }
                try await Task.sleep(for: .seconds(3))
            } while !Task.isCancelled
        } catch {
            guard request == revision, !Task.isCancelled else { return }
            if let action { failedIndex = action.index } else { problem = true }
        }
    }
}

private struct ShareAttachmentCard: View {
    let item: ShareReceipt.Item
    let working: Bool
    let disabled: Bool
    let failed: Bool
    let enrich: () -> Void
    let showOriginal: () -> Void

    private var metadata: String {
        if let host = item.target?.host { return host }
        if item.kind == "text" { return String(localized: "Quotation") }
        let format = FileTypeIcons.label(mimeType: item.mimeType, filename: item.name)
        var fields = [item.displayTitle == item.name ? format : item.name]
        if let size = item.size { fields.append(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)) }
        return fields.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Theme.Spacing.sm) {
                if let id = item.documentId, !id.isEmpty {
                    NavigationLink {
                        DocumentDetailView(documentId: id, presetTitle: item.displayTitle)
                    } label: {
                        heading
                        if item.target == nil {
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.textMuted)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Open document")
                } else {
                    heading
                }
                if let target = item.target {
                    Menu {
                        Link(destination: target) { Label("Open link", systemImage: "safari") }
                        if item.action == .refresh {
                            Button(ShareReceipt.Item.Action.refresh.label, systemImage: "arrow.clockwise", action: enrich)
                                .disabled(disabled)
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Link options")
                    .accessibilityHint(menuHint)
                    .help(menuHint)
                }
            }
            .padding(.vertical, Theme.Spacing.md)
            if item.documentId == nil, let text = item.text, !text.isEmpty, text != item.displayTitle {
                Text(verbatim: text)
                    .textSelection(.enabled)
                    .font(.subheadline)
                    .padding(.bottom, Theme.Spacing.md)
            }
            if working || failed || item.stateLabel != nil || item.hasOriginal == true || primaryAction != nil {
                Divider()
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Theme.Spacing.lg) { controls }
                    VStack(alignment: .leading, spacing: 0) { controls }
                }
                .frame(minHeight: Theme.tapTarget)
                .font(.subheadline)
            }
        }
        .padding(.horizontal, Theme.Spacing.lg)
        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.large))
        .tint(Theme.accent)
    }

    private var menuHint: String {
        item.action == .refresh
            ? String(localized: "Open the link or refresh saved content")
            : String(localized: "Open the link")
    }

    private var primaryAction: ShareReceipt.Item.Action? {
        item.action == .refresh ? nil : item.action
    }

    @ViewBuilder
    private var controls: some View {
        if working || item.status == "pending" {
            HStack(spacing: Theme.Spacing.sm) {
                ProgressView().controlSize(.small)
                let activity = item.target != nil ? String(localized: "Refreshing…") : String(localized: "Opening…")
                Text(working ? activity : (item.stateLabel ?? "")).foregroundStyle(Theme.textSecondary)
            }
        } else {
            if failed {
                Text(String(localized: "Failed")).foregroundStyle(Theme.warning)
                if item.target != nil {
                    Button("Retry", action: enrich).disabled(disabled).frame(minHeight: Theme.tapTarget)
                }
            } else {
                if let state = item.stateLabel { Text(state).foregroundStyle(Theme.textSecondary) }
                if let action = primaryAction {
                    Button(action.label, action: enrich).disabled(disabled).frame(minHeight: Theme.tapTarget)
                }
            }
            if item.hasOriginal == true {
                Button("View original", systemImage: "doc", action: showOriginal)
                    .disabled(disabled).frame(minHeight: Theme.tapTarget)
            }
        }
    }

    private var heading: some View {
        HStack(spacing: Theme.Spacing.md) {
            ShareItemIcon(item: item)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: item.displayTitle)
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(3)
                Text(verbatim: metadata)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct ShareItemIcon: View {
    let item: ShareReceipt.Item

    var body: some View {
        Group {
            if let preview = item.preview {
                SmallDocumentPicture(preview: preview, side: 44) { fileIcon }
            } else if item.kind == "file" {
                fileIcon
            } else {
                Image(systemName: item.kind == "url" ? "link" : "text.quote")
                    .font(.title2).foregroundStyle(Theme.accent)
            }
        }
        .frame(width: item.preview == nil ? 32 : 44)
        .accessibilityHidden(true)
    }

    private var fileIcon: some View {
        FileTypeIcon(mimeType: item.mimeType, filename: item.name, size: 26)
    }
}

#if DEBUG
#Preview("Shared documents") {
    NavigationStack { ShareDetails(entry: PreviewMocks.shares[1], receipt: PreviewMocks.shareReceipt) }
}

#Preview("Large text") {
    NavigationStack { ShareDetails(entry: PreviewMocks.shares[1], receipt: PreviewMocks.shareReceipt) }
        .dynamicTypeSize(.accessibility2)
}
#endif
#endif
