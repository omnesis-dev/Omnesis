// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

private struct DocumentPicturesKey: EnvironmentKey {
    static let defaultValue = DocumentPictures()
}

extension EnvironmentValues {
    /// The kept pictures of the documents a list shows, and what a model wrote
    /// about them, by document id. A document with neither is drawn as its
    /// source's icon and title.
    var documentPictures: DocumentPictures {
        get { self[DocumentPicturesKey.self] }
        set { self[DocumentPicturesKey.self] = newValue }
    }
}

/// Looks up the kept pictures of a list of documents and hands them to the rows
/// below through the environment, one request for the whole list. Each document
/// is asked about once; a lookup that failed is asked again when the list next
/// changes or shows. The store is optional, as in the rows: without one, or on a
/// gateway without Image Understanding, the list keeps its icons.
@available(iOS 17.0, *)
private struct DocumentPicturesModifier: ViewModifier {
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.documentPictures) private var given
    let documentIds: Set<String>
    let described: Bool
    @State private var found = DocumentPictures()
    @State private var wanted: Set<String> = []
    @State private var asked: Set<String> = []

    func body(content: Content) -> some View {
        content
            .environment(\.documentPictures, isOn ? given.merging(found) : DocumentPictures())
            // Not tied to the view's task: a list that grows while a lookup runs
            // must not cancel it, since those documents are already marked asked.
            .onChange(of: isOn ? documentIds : [], initial: true) { _, ids in
                wanted = ids
                Task { await lookUp() }
            }
    }

    private var isOn: Bool {
        store?.imageUnderstandingEnabled == true
    }

    private func lookUp() async {
        // A list that grows a document at a time asks for the newcomers together.
        if !asked.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
        let missing = wanted.subtracting(asked).subtracting(given.previews.keys)
        guard !missing.isEmpty, let search = store?.search else { return }
        asked.formUnion(missing)
        do {
            found = try await found.merging(search.documentPictures(ids: missing.sorted(), described: described))
        } catch {
            asked.subtract(missing)
        }
    }
}

@available(iOS 17.0, *)
extension View {
    /// `described` also asks what a model wrote about the pictures, for rows that show it.
    func documentPictures(for documentIds: some Sequence<String>, described: Bool = false) -> some View {
        modifier(DocumentPicturesModifier(documentIds: Set(documentIds), described: described))
    }
}

#endif
