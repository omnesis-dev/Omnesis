// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension Sequence<AgentTrailEvent> {
    /// The documents these events show a picture for. `related` adds the ones
    /// each event links to, for a timeline that lists all of them.
    func pictureDocumentIds(related: Bool = false) -> Set<String> {
        reduce(into: []) { ids, event in
            if let id = event.doc?.documentId ?? event.record?.boundDocumentId { ids.insert(id) }
            for attachment in event.attachments {
                if let id = attachment.doc?.documentId { ids.insert(id) }
            }
            if related { ids.formUnion(event.related.map(\.documentId)) }
        }
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Under a timeline entry: the small copy the gateway keeps of the document's
/// picture, then what a model wrote about it. Nothing for a document with
/// neither.
@available(iOS 17.0, *)
struct TimelineDocumentPicture: View {
    @Environment(\.documentPictures) private var pictures
    @Environment(\.openTrailDocument) private var openTrailDocument

    let documentId: String?
    var documentType: String?

    var body: some View {
        if let documentId {
            if let preview = pictures.previews[documentId] {
                DocumentPreviewThumbnail(
                    preview: preview,
                    subject: DocumentPreviewSubject(documentType: documentType),
                    size: .cited
                )
                .padding(.vertical, 2)
                .contentShape(Rectangle())
                .onTapGesture { openTrailDocument(documentId) }
            }
            if let caption = pictures.captions[documentId] {
                ImageDescriptionNote(caption: caption, compact: true)
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Cited photos show their kept picture") {
    CitationsDrawer(trailAnnotations: PreviewMocks.citedPhotoAnnotations, isOpen: .constant(true))
        .environment(\.documentPictures, PreviewMocks.citedPhotoPictures)
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
        .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding))
}

@available(iOS 17.0, *)
#Preview("A described photo that is also quoted") {
    CitationsDrawer(trailAnnotations: PreviewMocks.quotedPhotoAnnotations, isOpen: .constant(true))
        .environment(\.documentPictures, PreviewMocks.quotedPhotoPictures)
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
        .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding))
}
#endif
#endif
