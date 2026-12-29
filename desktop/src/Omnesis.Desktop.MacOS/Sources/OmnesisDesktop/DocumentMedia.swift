// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import ImageIO
import Omnesis
import SwiftUI

/// Downsample off the UI actor before a list of viewport captures reaches AppKit.
enum DesktopPreviewDecoder {
    static func decode(_ data: Data, limit: Int) async -> CGImage? {
        guard !Task.isCancelled,
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: limit,
        ] as CFDictionary)
    }
}

/// Keep row images and pending work scoped to one library and one capture revision.
struct DesktopPreview<Content: View, Fallback: View>: View {
    let preview: DocumentPreview?
    let context: DesktopAPIContext?
    let size: CGSize?
    /// Shows the fallback instead of a loading shape until the image arrives.
    var fallbackWhileLoading = false
    @ViewBuilder var content: (Image) -> Content
    @ViewBuilder var fallback: () -> Fallback

    var body: some View {
        if let preview, let context, context.isCurrent, Self.validPath(preview.url) {
            Loaded(
                preview: preview, context: context, size: size, fallbackWhileLoading: fallbackWhileLoading,
                content: content, fallback: fallback
            )
                .id(preview).id(ObjectIdentifier(context))
        } else {
            fallback()
        }
    }

    static func validPath(_ path: String) -> Bool {
        path.wholeMatch(of: #/\/documents\/[a-zA-Z0-9_-]+\/preview/#) != nil
    }

    private struct Loaded: View {
        let preview: DocumentPreview
        let context: DesktopAPIContext
        let size: CGSize?
        let fallbackWhileLoading: Bool
        let content: (Image) -> Content
        let fallback: () -> Fallback
        @State private var image: NSImage?
        @State private var failed = false

        var body: some View {
            Group {
                if let image {
                    content(Image(nsImage: image))
                } else if failed || fallbackWhileLoading {
                    fallback()
                } else if let size {
                    DesktopTheme.elevated.frame(width: size.width, height: size.height).modifier(DesktopShimmer())
                } else {
                    DesktopTheme.elevated.aspectRatio(CGFloat(preview.aspectRatio ?? 1.5), contentMode: .fit)
                        .frame(maxWidth: CGFloat(max(1, preview.width))).modifier(DesktopShimmer())
                }
            }
            .task {
                guard image == nil, !failed else { return }
                do {
                    let data = try await context.perform { api in try await api.previews.imageData(for: preview) }
                    let limit = size.map { Int(max($0.width, $0.height) * 3) } ?? 4096
                    let decoded = await DesktopPreviewDecoder.decode(data, limit: limit)
                    guard context.isCurrent, !Task.isCancelled else { return }
                    image = decoded.map { NSImage(cgImage: $0, size: .zero) }
                    failed = image == nil
                } catch {
                    if !Task.isCancelled { failed = true }
                }
            }
        }
    }
}

struct DesktopPreviewThumbnail<Fallback: View>: View {
    let preview: DocumentPreview?
    let context: DesktopAPIContext?
    var width: CGFloat = 76
    var height: CGFloat = 48
    @ViewBuilder var fallback: () -> Fallback

    var body: some View {
        DesktopPreview(preview: preview, context: context, size: CGSize(width: width, height: height)) { image in
            image.resizable().scaledToFill().frame(width: width, height: height)
        } fallback: { fallback() }
        .clipShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control))
        .accessibilityHidden(true)
    }
}

/// A document's preview image above its text, at its own aspect ratio, never wider than the text.
/// Nothing is shown when the image can't be read.
struct DesktopDocumentPreviewImage: View {
    let preview: DocumentPreview
    let title: String
    var context: DesktopAPIContext?
    var body: some View {
        DesktopPreview(preview: preview, context: context, size: nil) { image in
            VStack(alignment: .leading, spacing: 4) {
                image.resizable().aspectRatio(contentMode: .fit)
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
        } fallback: { EmptyView() }
    }
}

/// The files a document carries, as tiles above its text: each file's preview, or its kind, and
/// its name. A tile opens the indexed document.
/// The original, when available, has a separate action.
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
                openPage(attachment)
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    DesktopPreviewThumbnail(preview: attachment.preview, context: context, width: 112, height: 80) {
                        Image(systemName: Self.symbol(attachment.mimeType)).font(.system(size: 24))
                            .foregroundStyle(DesktopTheme.secondary).frame(width: 112, height: 80).background(DesktopTheme.surface)
                    }
                    Text(name).font(DesktopDesignTokens.Typography.caption).lineLimit(2).frame(width: 112, alignment: .leading)
                    if let detail = Self.detail(attachment) {
                        Text(detail).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.tertiary).lineLimit(1)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
            .help("Open \(name)")
            .accessibilityLabel("Open \(name)")
            .accessibilityIdentifier("document-attachment-" + attachment.id)
            if let original {
                Button("Open Original", systemImage: "arrow.up.right") { NSWorkspace.shared.open(original) }
                    .buttonStyle(.plain).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.accent)
                    .help("Open this attachment in its source")
                    .accessibilityLabel("Open the original of \(name)")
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
