// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

/// Loads a document's preview image from the library, with the Mac's own sign-in.
@MainActor
private func desktopPreviewImage(_ preview: DocumentPreview, context: DesktopAPIContext) async throws -> NSImage? {
    let data = try await context.perform { api in
        try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.session)
            .previews.imageData(for: preview)
    }
    return NSImage(data: data)
}

/// A document's preview image above its text, at its own aspect ratio, never wider than the text.
/// Nothing is shown when the image can't be read.
struct DesktopDocumentPreviewImage: View {
    let preview: DocumentPreview
    let title: String
    var context: DesktopAPIContext?
    @State private var image: NSImage?

    var body: some View {
        Group {
            if let image {
                VStack(alignment: .leading, spacing: 4) {
                    Image(nsImage: image).resizable().aspectRatio(contentMode: .fit)
                        .frame(maxWidth: CGFloat(max(preview.width, 1)))
                        .clipShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(DesktopTheme.border))
                        .accessibilityLabel("Preview of \(title.isEmpty ? "this document" : title)")
                    if let captured = DesktopFriendlyDate.relative(DesktopFriendlyDate.parse(preview.capturedAt)) {
                        Text("Preview captured \(captured)").font(DesktopDesignTokens.Typography.caption)
                            .foregroundStyle(DesktopTheme.tertiary)
                    }
                }
                .accessibilityIdentifier("document-preview")
            }
        }
        .task(id: preview.url) {
            guard let context else { return }
            do {
                image = try await desktopPreviewImage(preview, context: context)
            } catch {
                if !DesktopPlainFailure.isCancellation(error) {
                    desktopLibraryLog.info("A document preview could not be loaded: \(String(describing: error), privacy: .private)")
                }
            }
        }
    }
}

/// The files a document carries, as tiles above its text: each file's preview, or its kind, and
/// its name. A tile opens the original where its source keeps it and the file's own page otherwise;
/// when it opens the original, a small button under it opens the file's page.
struct DesktopAttachmentStrip: View {
    let attachments: [DocumentAttachment]
    var context: DesktopAPIContext?
    let openPage: (DocumentAttachment) -> Void

    var body: some View {
        DesktopFlowLayout(spacing: DesktopDesignTokens.Space.small) {
            ForEach(attachments) { attachment in tile(attachment) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(attachments.count == 1 ? "1 attachment" : "\(attachments.count) attachments")
        .accessibilityIdentifier("document-attachments")
    }

    private func tile(_ attachment: DocumentAttachment) -> some View {
        let name = attachment.title.isEmpty ? "Untitled attachment" : attachment.title
        let original = DesktopOpenInSourceIcon.url(appUrl: attachment.appUrl, sourceUrl: attachment.sourceUrl)
        return VStack(alignment: .leading, spacing: 4) {
            Button {
                if let original { NSWorkspace.shared.open(original) } else { openPage(attachment) }
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    DesktopAttachmentThumbnail(attachment: attachment, context: context)
                    Text(name).font(DesktopDesignTokens.Typography.caption).lineLimit(2).frame(width: 112, alignment: .leading)
                    if let detail = Self.detail(attachment) {
                        Text(detail).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.tertiary).lineLimit(1)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
            .help(original == nil ? "Open \(name)" : "Open the original of \(name)")
            .accessibilityLabel(original == nil ? "Open \(name)" : "Open the original of \(name)")
            .accessibilityIdentifier("document-attachment-" + attachment.id)
            if original != nil {
                Button("Read Here", systemImage: "doc.text") { openPage(attachment) }
                    .buttonStyle(.plain).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.accent)
                    .help("Open this attachment’s page in Omnesis")
                    .accessibilityLabel("Read \(name) in Omnesis")
            }
        }
        .padding(DesktopDesignTokens.Space.small)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(DesktopTheme.border))
    }

    /// "PDF · 4 pages · 182 KB".
    static func detail(_ attachment: DocumentAttachment) -> String? {
        var parts: [String] = []
        if let mime = attachment.mimeType, let kind = mime.split(separator: "/").last {
            let label = String(kind).uppercased()
            parts.append(label.count <= 4 ? label : "File")
        }
        if let pages = attachment.pages { parts.append(pages == 1 ? "1 page" : "\(pages) pages") }
        if let size = attachment.sizeBytes { parts.append(ByteCountFormatter.string(fromByteCount: size, countStyle: .file)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    static func symbol(_ mime: String?) -> String {
        guard let mime else { return "paperclip" }
        if mime.hasPrefix("image/") { return "photo" }
        if mime == "application/pdf" { return "doc.richtext" }
        if mime.hasPrefix("audio/") { return "waveform" }
        if mime.hasPrefix("video/") { return "film" }
        if mime.contains("sheet") || mime.contains("csv") || mime.contains("excel") { return "tablecells" }
        return "doc.text"
    }
}

/// An attachment's preview image cropped into its tile, or the mark of its kind.
private struct DesktopAttachmentThumbnail: View {
    let attachment: DocumentAttachment
    var context: DesktopAPIContext?
    @State private var image: NSImage?

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control).fill(DesktopTheme.surface)
            if let image {
                Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
            } else {
                Image(systemName: DesktopAttachmentStrip.symbol(attachment.mimeType))
                    .font(.system(size: 24)).foregroundStyle(DesktopTheme.secondary)
            }
        }
        .frame(width: 112, height: 80)
        .clipShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control))
        .accessibilityHidden(true)
        .task(id: attachment.preview?.url) {
            guard let preview = attachment.preview, let context else { return }
            image = try? await desktopPreviewImage(preview, context: context)
        }
    }
}
