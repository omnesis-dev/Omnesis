// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

private struct CitedDocumentPreviewsKey: EnvironmentKey {
    static let defaultValue: [String: DocumentPreview] = [:]
}

extension EnvironmentValues {
    /// The kept pictures of the documents a timeline lists, by document id.
    /// A document that is not in it is drawn without a picture.
    var citedDocumentPreviews: [String: DocumentPreview] {
        get { self[CitedDocumentPreviewsKey.self] }
        set { self[CitedDocumentPreviewsKey.self] = newValue }
    }
}

/// Looks up the kept pictures of a list of cited documents and hands them to
/// the rows below through the environment. Each document is asked about once;
/// a lookup that failed is asked again when the list next changes or shows.
@available(iOS 17.0, *)
private struct CitedDocumentPreviewsModifier: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(\.citedDocumentPreviews) private var given
    let documentIds: Set<String>
    @State private var found: [String: DocumentPreview] = [:]
    @State private var asked: Set<String> = []

    func body(content: Content) -> some View {
        content
            .environment(\.citedDocumentPreviews, given.merging(found) { _, new in new })
            // Not tied to the view's task: a list that grows while a lookup runs
            // must not cancel it, since those documents are already marked asked.
            .onChange(of: documentIds, initial: true) { Task { await lookUp() } }
    }

    private func lookUp() async {
        let missing = documentIds.subtracting(asked)
        guard !missing.isEmpty, let search = store.search else { return }
        asked.formUnion(missing)
        do {
            let previews = try await search.documentPreviews(ids: missing.sorted())
            found.merge(previews) { _, new in new }
        } catch {
            asked.subtract(missing)
        }
    }
}

@available(iOS 17.0, *)
extension View {
    func citedDocumentPreviews(for documentIds: Set<String>) -> some View {
        modifier(CitedDocumentPreviewsModifier(documentIds: documentIds))
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Cited photos show their kept picture") {
    CitationsDrawer(trailAnnotations: PreviewMocks.citedPhotoAnnotations, isOpen: .constant(true))
        .environment(\.citedDocumentPreviews, PreviewMocks.citedPhotoPreviews)
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
        .environment(AppStore.preview())
}
#endif
#endif
