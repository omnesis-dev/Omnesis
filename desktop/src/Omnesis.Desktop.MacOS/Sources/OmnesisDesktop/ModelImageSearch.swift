// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import SwiftUI

/// Finding pictures by what they show: how far it is, and the small copies kept for each source.
struct DesktopImageSearch: Decodable, Equatable {
    struct Copies: Decodable, Equatable, Identifiable {
        let sourceId: String
        let images: Int
        let bytes: Int64

        var id: String {
            sourceId
        }
    }

    static let role = "image-embedder"

    let status: ImageSearchStatus
    let sources: [Copies]
    /// Sources whose pictures from before copies were kept can be fetched; nil from a library that doesn't list them.
    let olderPictures: [OlderPictures]?

    private enum CodingKeys: String, CodingKey { case sources, olderPictures }

    init(from decoder: Decoder) throws {
        status = try ImageSearchStatus(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sources = try values.decodeIfPresent([Copies].self, forKey: .sources) ?? []
        olderPictures = try values.decodeIfPresent(ReadableList<OlderPictures>.self, forKey: .olderPictures)?.items
    }

    /// How many pictures can be found by what they show, in one line.
    var progress: String? {
        switch status.state {
        case .indexing where status.servingPrevious:
            "Preparing for the new model: \(status.embedded.formatted()) of \(Self.count(status.images))"
        case .indexing: "\(status.embedded.formatted()) of \(Self.count(status.images)) searchable"
        case .ready where status.images == 0: "No small copies yet"
        case .ready: "\(Self.count(status.embedded)) searchable"
        case .off, .unavailable: nil
        }
    }

    /// What the progress alone does not say.
    var notes: String? {
        let notes = [
            status.state == .indexing && status.servingPrevious ? "Search keeps using the previous model until then." : nil,
            status.failed > 0
                ? "The model could not read \(Self.count(status.failed)). "
                + (status.failed == 1 ? "It can still be found by its text." : "They can still be found by their text.")
                : nil,
            status.images == 0
                ? olderPictures == nil
                ? "New pictures get a small copy as they sync. Resync a source to include older ones." : "New pictures get one as they sync."
                : nil,
            sentTo,
        ].compactMap(\.self)
        return notes.isEmpty ? nil : notes.joined(separator: " ")
    }

    /// Who receives the copies, while the model runs somewhere else.
    private var sentTo: String? {
        guard status.remote, let recipient = status.recipient else { return nil }
        return "Your library sends the small copies to \(recipient), which runs \(status.model ?? "the model")."
    }

    static func count(_ images: Int) -> String {
        images == 1 ? "1 picture" : "\(images.formatted()) pictures"
    }

    static func size(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

/// The part of the image search page that other kinds of AI work do not have: its state, reading
/// every picture again, and the small copies the library keeps.
struct DesktopImageSearchSection: View {
    let model: DesktopAISettingsModel
    @Environment(DesktopStore.self) private var store
    @State private var confirmAgain = false
    @State private var deleting: DesktopImageSearch.Copies?
    /// The source whose copies are being deleted, or `again` while reading everything again is being started.
    @State private var working: String?
    @State private var problem: String?

    private static let again = "again"
    private static let guide = URL(string: "https://omnesis.dev/docs/experimental#image-search")
    private static let steps = [
        "1. Start a server with vLLM, or get a key from Jina or Voyage.",
        "2. Add its address or key below.",
        "3. Choose the model.",
    ]

    var body: some View {
        if let search = model.imageSearch {
            if let problem {
                DesktopInlineNotice(tone: .error, text: problem).accessibilityIdentifier("image-search-problem")
            }
            state(search)
            if !search.sources.isEmpty { copies(search) }
            // The older pictures below say when phone photos arrive.
            if model.olderPictures == nil {
                Text("Phone photos are included only after you turn on “Find photos by what they show” in the Photos source on your phone.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("image-search-phones")
            }
        }
    }

    /// The pictures waiting for the model, when there are any.
    private var waiting: ModelPending? {
        model.pending.pending(DesktopImageSearch.role).flatMap { $0.hasWork ? $0 : nil }
    }

    @ViewBuilder
    private func state(_ search: DesktopImageSearch) -> some View {
        switch search.status.state {
        case .off:
            DesktopStatusCard(
                kind: .off,
                title: "Your pictures are found by their text only",
                message: "Choose a model to also find photos and picture attachments by what they show. It needs a server "
                    + "running a model that understands both pictures and words, such as Qwen3-VL-Embedding. "
                    + "Text search works the same with or without it.\n\n" + Self.steps.joined(separator: "\n")
            ) {
                Button("Show Me How") { if let guide = Self.guide { store.openBrowser(guide) } }
                    .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("image-search-guide")
            }
            .accessibilityIdentifier("image-search-state")
            if let waiting { DesktopModelPendingCard(pending: waiting) }
        case .unavailable:
            let title = "Pictures can’t be found by what they show right now"
            let reason = search.status.plainReason ?? "The chosen model isn’t responding."
            if let waiting {
                DesktopModelPendingCard(pending: waiting, problem: (title, reason), saysItContinues: search.status.saysWhatToDo)
            } else {
                DesktopStatusCard(kind: .attention, title: title, message: reason).accessibilityIdentifier("image-search-state")
            }
        case .indexing, .ready:
            let indexing = search.status.state == .indexing
            let progress = indexing && search.status.images > 0
                ? DesktopStatusProgress(fraction: min(1, Double(search.status.embedded) / Double(search.status.images))) : nil
            Group {
                if let waiting {
                    DesktopModelPendingCard(pending: waiting, notes: search.notes) { again(search) }
                } else {
                    DesktopStatusCard(
                        kind: indexing ? .working : .ready, title: search.progress ?? "", message: search.notes, progress: progress
                    ) { again(search) }
                        .accessibilityIdentifier("image-search-state")
                }
            }
            .confirmationDialog("Read all pictures again?", isPresented: $confirmAgain, titleVisibility: .visible) {
                Button("Read Again") {
                    run(Self.again, failure: "Omnesis couldn’t start this. Try again.") { try await model.readImagesAgain() }
                }
                .accessibilityIdentifier("image-search-reembed-confirm")
            } message: {
                Text("The model reads every small copy from the beginning. Until it finishes, searches may miss pictures by what "
                    + "they show. Text search is unaffected." + (search.status.recipient == nil ? "" : " " + PictureCopy.paidPerPicture))
            }
        }
    }

    @ViewBuilder
    private func again(_ search: DesktopImageSearch) -> some View {
        if search.status.images > 0 {
            Button("Read All Pictures Again") { confirmAgain = true }
                .buttonStyle(DesktopButtonStyle()).disabled(working != nil)
                .accessibilityIdentifier("image-search-reembed")
        }
    }

    private func copies(_ search: DesktopImageSearch) -> some View {
        DesktopSection(
            title: "Small copies",
            footnote: "Omnesis keeps one small copy of each picture, \(DesktopImageSearch.size(search.status.bytes)) in all. "
                + "Originals stay where they are."
        ) {
            DesktopRowList(items: search.sources) { copies in
                let source = store.sourceIdentity(copies.sourceId)
                DesktopListRow(title: source.name, detail: detail(copies), art: source.art) {
                    if working == copies.sourceId { DesktopActivityIndicator().controlSize(.small) }
                    Button("Delete Copies…") { deleting = copies }
                        .buttonStyle(DesktopButtonStyle()).disabled(working != nil)
                        .accessibilityLabel("Delete the small copies of \(source.name)")
                        .accessibilityIdentifier("image-copies-delete-" + copies.sourceId)
                }
            }
        }
        .accessibilityIdentifier("image-search-copies")
        .confirmationDialog(
            "Delete the small copies of \(deleting.map { store.sourceFullName($0.sourceId) } ?? "this source")?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible,
            presenting: deleting
        ) { copies in
            Button("Delete Copies", role: .destructive) {
                run(copies.sourceId, failure: "The copies weren’t deleted. Try again.") {
                    try await model.deleteImageCopies(sourceId: copies.sourceId)
                }
            }
            .accessibilityIdentifier("image-copies-delete-confirm")
        } message: { copies in
            Text("These pictures will no longer show in results or be found by what they show. Their text stays searchable. " +
                (model.imageDescriptions == nil ? "" : PictureCopy.descriptionsStay + " ") + newCopies(copies))
        }
    }

    /// What decides about new copies: this library's own setting, or the device that sends them.
    private func newCopies(_ copies: DesktopImageSearch.Copies) -> String {
        store.sources.first { $0.id == copies.sourceId }?.pushBased == true
            ? "New copies are controlled on the device that sends them: for phone photos, turn off “Find photos by what they show” on the phone."
            : "New pictures still get copies while “Keep small image copies” is on. Getting deleted copies back needs a resync, "
            + "which may not recover all of them."
    }

    /// Whose copies they are, how many and how large.
    private func detail(_ copies: DesktopImageSearch.Copies) -> String {
        let account = store.sources.first { $0.id == copies.sourceId }.flatMap { store.sourceAccount($0) }
        return [account, "\(DesktopImageSearch.count(copies.images)), \(DesktopImageSearch.size(copies.bytes))"]
            .compactMap(\.self).joined(separator: " · ")
    }

    private func run(_ key: String, failure: String, _ action: @escaping @MainActor () async throws -> Void) {
        model.context?.run { _ in
            working = key
            problem = nil
            defer { working = nil }
            do {
                try await action()
            } catch is CancellationError {} catch {
                problem = DesktopSettingsError.sentence(error, failure)
            }
        }
    }
}
