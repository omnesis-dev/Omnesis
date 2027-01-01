// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One of a source's newest items: its title and when it is from, and under them the files attached to it.
/// The row opens the item and each file opens its own document.
struct DesktopRecentItemRow: View {
    let document: RecentDocument
    let context: DesktopAPIContext?
    let open: (DesktopDocumentSelection) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            DesktopListRow(
                title: document.title.isEmpty ? "Untitled" : document.title,
                detail: Self.date(document).map { DesktopSourceText.relative($0) },
                action: openDocument
            ) {
                DesktopPreviewThumbnail(preview: document.preview, context: context) { EmptyView() }
            }.accessibilityIdentifier("source-recent-\(document.id)")
            if !document.attachments.isEmpty {
                DesktopRecentItemFiles(document: document, context: context, open: open, openDocument: openDocument)
                    .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.bottom, DesktopDesignTokens.Space.medium)
            }
        }
    }

    private func openDocument() {
        open(DesktopDocumentSelection(id: document.id, title: document.title, originalURL: nil))
    }

    /// When the item last changed or a file was added to it, whichever is later.
    static func date(_ document: RecentDocument) -> Date? {
        let stamps: [String?] = [document.latestAt, document.sourceUpdatedAt ?? document.sourceCreatedAt]
        return stamps.compactMap { $0.flatMap(DesktopSourceText.date) }.max()
    }
}

/// The newest files of an item, each its picture or its kind over its name, and a last tile for the others.
private struct DesktopRecentItemFiles: View {
    let document: RecentDocument
    let context: DesktopAPIContext?
    let open: (DesktopDocumentSelection) -> Void
    let openDocument: () -> Void

    /// The most tiles shown. When there are more files, the last one leads to the others.
    private static let tiles = 6
    private static let size = CGSize(width: 96, height: 68)

    private var shown: ArraySlice<DocumentAttachment> {
        document.attachments.prefix(count > Self.tiles ? Self.tiles - 1 : Self.tiles)
    }

    private var count: Int {
        document.attachments.count + document.otherAttachments
    }

    private var others: Int {
        count - shown.count
    }

    var body: some View {
        DesktopFlowLayout(spacing: DesktopDesignTokens.Space.small) {
            ForEach(shown) { file in tile(file) }
            if others > 0 {
                Button(action: openDocument) {
                    Text(verbatim: "+\(others.formatted())").font(DesktopDesignTokens.Typography.body.weight(.medium))
                        .foregroundStyle(DesktopTheme.secondary)
                        .frame(width: Self.size.width, height: Self.size.height)
                        .background(DesktopTheme.surface, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control))
                        .overlay(outline)
                }
                .buttonStyle(.plain)
                .help("Open \(document.title)")
                .accessibilityLabel(others == 1 ? "1 more attached file" : "\(others.formatted()) more attached files")
                .accessibilityIdentifier("source-recent-more-files-\(document.id)")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Attached files")
    }

    private var outline: some View {
        RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control).strokeBorder(DesktopTheme.border)
    }

    private func tile(_ file: DocumentAttachment) -> some View {
        let name = file.title.isEmpty ? "Untitled attachment" : file.title
        return Button {
            open(DesktopDocumentSelection(id: file.id, title: file.title, originalURL: nil))
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                DesktopPreviewThumbnail(preview: file.preview, context: context, width: Self.size.width, height: Self.size.height) {
                    Image(systemName: DesktopAttachmentStrip.symbol(file.mimeType)).font(.system(size: 22))
                        .foregroundStyle(DesktopTheme.secondary)
                        .frame(width: Self.size.width, height: Self.size.height).background(DesktopTheme.surface)
                }
                .overlay(outline)
                Text(name).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                    .lineLimit(1).truncationMode(.middle).frame(width: Self.size.width, alignment: .leading)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(name)
        .accessibilityLabel("Open \(name)")
        .accessibilityIdentifier("source-recent-file-\(file.id)")
    }
}
