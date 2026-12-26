// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What stands before a document's title in a row: its picture when the gateway
/// keeps a small copy, else its source's icon. The icon stays while the picture
/// loads and when it cannot be shown.
///
/// The picture is larger than the icon, but a row is never laid out taller for
/// it: it borrows the space the row already has above and below the icon.
@available(iOS 17.0, *)
struct DocumentIcon: View {
    @Environment(\.documentPictures) private var pictures

    /// Nil for a document whose picture must not be shown.
    let documentId: String?
    let sourceId: String
    let store: AppStore
    /// The icon's side.
    let size: CGFloat
    /// The picture's side. No more than the row's own height, or neighbouring
    /// pictures touch.
    let pictureSize: CGFloat
    /// The picture the row's own data names; a row without one is looked up in
    /// the list's.
    var preview: DocumentPreview?

    var body: some View {
        if let known = preview ?? documentId.flatMap({ pictures.previews[$0] }) {
            SmallDocumentPicture(preview: known, side: pictureSize) { icon }
                .frame(width: pictureSize, height: size)
        } else {
            icon
        }
    }

    private var icon: some View {
        SourceIconView(sourceId: sourceId, store: store, size: size)
    }
}

/// A document's picture cropped to a small square, or `fallback` while it loads
/// and when it cannot be shown.
@available(iOS 17.0, *)
struct SmallDocumentPicture<Fallback: View>: View {
    let preview: DocumentPreview
    let side: CGFloat
    @ViewBuilder let fallback: () -> Fallback

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: min(side / 5, Theme.Radius.medium))
        DocumentPreviewPicture(preview: preview, maxPixelSize: DocumentPreviewPixelSize.thumbnail) { phase in
            if case .loaded(let image) = phase {
                Color.clear
                    .overlay(alignment: DocumentPreviewSubject.picture.cropAlignment) {
                        Image(uiImage: image).resizable().scaledToFill()
                    }
                    .frame(width: side, height: side)
                    .clipShape(shape)
                    .overlay(shape.stroke(Theme.border, lineWidth: 0.5))
            } else {
                fallback()
            }
        }
        .accessibilityHidden(true)
    }
}

/// The picture at the end of a row that has no icon to stand in for. The row
/// keeps its height, and a document without a picture its whole width.
@available(iOS 17.0, *)
struct TrailingDocumentPicture: View {
    @Environment(\.documentPictures) private var pictures
    var documentId: String?
    var preview: DocumentPreview?
    var side: CGFloat = 36

    var body: some View {
        if let known = preview ?? documentId.flatMap({ pictures.previews[$0] }) {
            SmallDocumentPicture(preview: known, side: side) { Color.clear }
                .frame(width: side, height: 0)
        }
    }
}

#if DEBUG
/// One row per state, at the sizes the app uses.
@available(iOS 17.0, *)
struct DocumentIconGallery: View {
    private static let missing = DocumentPreview(
        url: "/documents/no-longer-kept/preview",
        contentType: "image/jpeg",
        width: 768,
        height: 576,
        capturedAt: "2026-06-20T10:41:00Z"
    )

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach([(11.0, 18.0), (14, 24), (20, 34)], id: \.0) { size, picture in
                row("Red bicycle by the canal", size, picture, PreviewMocks.citedPhotoPreviews["photo-bicycle"])
                row("Lake at dusk", size, picture, PreviewMocks.citedPhotoPreviews["photo-lake"])
                row("A picture that cannot be loaded", size, picture, Self.missing)
                row("A document without a picture", size, picture, nil)
            }
        }
        .padding()
        .background(Theme.bgPrimary)
    }

    private func row(_ title: String, _ size: CGFloat, _ picture: CGFloat, _ preview: DocumentPreview?) -> some View {
        HStack(spacing: 8) {
            DocumentIcon(
                documentId: title,
                sourceId: PreviewMocks.sourceGmail.id,
                store: AppStore.preview(),
                size: size,
                pictureSize: picture,
                preview: preview
            )
            Text(title).font(.footnote)
            Spacer(minLength: 0)
        }
        .frame(height: picture + 6)
    }
}

@available(iOS 17.0, *)
#Preview("Document icons — picture, failed, none") {
    DocumentIconGallery()
        .environment(AppStore.preview())
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
}
#endif
#endif
