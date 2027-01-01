// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

private struct DesktopDocumentPicturesKey: EnvironmentKey {
    static let defaultValue = DocumentPictures()
}

extension EnvironmentValues {
    /// The small pictures of the documents a list shows, and what a model wrote about them, by document id.
    var documentPictures: DocumentPictures {
        get { self[DesktopDocumentPicturesKey.self] }
        set { self[DesktopDocumentPicturesKey.self] = newValue }
    }
}

extension DesktopStore {
    /// Whether the owner turned on Image Understanding in Omnesis Lab; false until the library says so.
    var imageUnderstanding: Bool { approvals.features.imageUnderstanding }

    /// Whether documents have pictures for a row to show: Image Understanding is on, or a source saves previews
    /// of its attachments. False until the library says so.
    var showsDocumentPictures: Bool {
        imageUnderstanding || approvals.features.capabilities?.hasAttachmentPreviews == true
    }
}

/// Looks up the pictures of a list of documents and hands them to the rows below through the environment, one
/// request for the whole list. Each document is asked about once; a lookup that failed is repeated when the
/// list next changes, since the rows read well without it. While the library has no pictures to show nothing is
/// asked and the rows have none.
private struct DesktopDocumentPicturesModifier: ViewModifier {
    @Environment(DesktopStore.self) private var store: DesktopStore?
    @Environment(\.documentPictures) private var given
    let documentIds: Set<String>
    let described: Bool
    let context: DesktopAPIContext?
    @State private var found = DocumentPictures()
    @State private var asked: Set<String> = []

    func body(content: Content) -> some View {
        let shown = store?.showsDocumentPictures == true
        return content
            .environment(\.documentPictures, shown ? given.merging(found) : DocumentPictures())
            // Not tied to the view's task: a document that arrives while a lookup runs must not cancel it.
            .onChange(of: shown ? documentIds : [], initial: true) { _, ids in
                (context ?? store?.apiContext)?.run { context in await lookUp(ids, in: context) }
            }
    }

    private func lookUp(_ ids: Set<String>, in context: DesktopAPIContext) async {
        let missing = ids.subtracting(asked)
        guard !missing.isEmpty else { return }
        asked.formUnion(missing)
        do {
            found = try await found.merging(context.perform { api in
                try await SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                    .documentPictures(ids: missing.sorted(), described: described)
            })
        } catch {
            asked.subtract(missing)
        }
    }
}

/// Hands the rows below the pictures their list already came with, while the library has pictures to show.
private struct DesktopKnownPicturesModifier: ViewModifier {
    @Environment(DesktopStore.self) private var store: DesktopStore?
    let known: DocumentPictures

    func body(content: Content) -> some View {
        content.environment(\.documentPictures, store?.showsDocumentPictures == true ? known : DocumentPictures())
    }
}

extension View {
    func documentPictures(known: DocumentPictures) -> some View {
        modifier(DesktopKnownPicturesModifier(known: known))
    }

    /// `described` also asks what a model wrote about the pictures, for rows that show it.
    func documentPictures(
        for documentIds: some Sequence<String>, described: Bool = false, context: DesktopAPIContext? = nil
    ) -> some View {
        modifier(DesktopDocumentPicturesModifier(documentIds: Set(documentIds), described: described, context: context))
    }
}

/// What stands before a document's title in a row: its picture when the library keeps a small copy, else
/// `icon`, which also stays while the picture loads and when it can't be shown. The picture is larger than the
/// icon but borrows the space the row already has around it, so no row is taller for it.
struct DesktopDocumentIcon<Icon: View>: View {
    @Environment(DesktopStore.self) private var store: DesktopStore?
    @Environment(\.documentPictures) private var pictures
    /// Nil for a document whose picture must not be shown.
    let documentId: String?
    var context: DesktopAPIContext?
    let size: CGFloat
    let pictureSize: CGFloat
    @ViewBuilder var icon: () -> Icon

    var body: some View {
        if let known = documentId.flatMap({ pictures.previews[$0] }) {
            let shape = RoundedRectangle(cornerRadius: min(pictureSize / 5, DesktopDesignTokens.Radius.control))
            DesktopPreview(
                preview: known, context: context ?? store?.apiContext,
                size: CGSize(width: pictureSize, height: pictureSize), fallbackWhileLoading: true
            ) { image in
                image.resizable().scaledToFill().frame(width: pictureSize, height: pictureSize).clipShape(shape)
                    .overlay(shape.strokeBorder(DesktopTheme.border, lineWidth: 0.5))
            } fallback: { icon() }
                .frame(width: pictureSize, height: size)
                .accessibilityHidden(true)
        } else {
            // As wide as a picture in a list that has some, so every title starts at the same place.
            icon().frame(width: pictures.previews.isEmpty ? nil : pictureSize)
        }
    }
}

/// What a model wrote about a picture, apart from the document's own text and saying who wrote it.
struct DesktopImageDescription: View {
    let caption: DocumentCaption
    /// Under a citation, where it is one part of a small card.
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 2 : DesktopDesignTokens.Space.small) {
            Text(PictureCopy.descriptionTitle)
                .font(compact ? .system(size: 11, weight: .medium) : DesktopDesignTokens.Typography.section)
                .foregroundStyle(compact ? DesktopTheme.tertiary : DesktopTheme.ink)
                .accessibilityAddTraits(compact ? [] : .isHeader)
            Text(verbatim: caption.text)
                .font(compact ? .system(size: 12) : DesktopDesignTokens.Typography.body)
                .foregroundStyle(compact ? DesktopTheme.secondary : DesktopTheme.ink)
                .lineLimit(compact ? 4 : nil).textSelection(.enabled)
            Text(caption.attribution)
                .font(compact ? .system(size: 11) : DesktopDesignTokens.Typography.metadata)
                .foregroundStyle(DesktopTheme.tertiary)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("document-image-description")
    }
}
