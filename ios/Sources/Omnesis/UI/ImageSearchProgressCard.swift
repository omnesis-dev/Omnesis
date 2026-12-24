// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How far image search has got, on its model page: what is searchable, what
/// the model could not read, and whether the copies leave the gateway.
@available(iOS 17.0, *)
struct ImageSearchProgressCard: View {
    static let role = "image-embedder"

    let status: ImageSearchStatus

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(headline)
                .scaledFont(size: 14, weight: .semibold)
                .foregroundStyle(status.state == .unavailable ? Theme.warning : Theme.textPrimary)
            if status.state == .indexing {
                ProgressView(value: Double(min(status.embedded, status.images)), total: Double(max(status.images, 1)))
                    .tint(Theme.accent)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 4) {
                if status.servingPrevious {
                    Text(String(localized: "Searches still use the previous model until this finishes."))
                }
                if status.failed > 0 {
                    Text(String(localized: "The model could not read \(status.failed.formatted()) images."))
                }
                if let recipient = status.recipientLine { Text(recipient) }
                if status.bytes > 0 {
                    Text(String(localized: "Small copies use \(ModelManagement.formatBytes(Int(clamping: status.bytes))) on your gateway."))
                }
            }
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textSecondary)
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
    }

    /// On this page "Choose an image search model" is the list right below.
    private var headline: String {
        if status.state != .unavailable, status.images == 0 {
            return String(localized: "No small copies yet. New pictures get one as they sync; resync a source to include older ones.")
        }
        if status.state == .off {
            return String(localized: "\(status.images.formatted()) small copies kept. Choose a model to search them.")
        }
        return status.summary
    }
}

/// Asked before a model outside the gateway's machine is given the copies.
@available(iOS 17.0, *)
struct RemoteImageModelConfirmation: ViewModifier {
    @Binding var option: ModelManagement.PickerOption?
    let recipient: (ModelManagement.PickerOption) -> String
    let onConfirm: (ModelManagement.PickerOption) -> Void

    func body(content: Content) -> some View {
        content.alert(
            "Send small copies of your images to \(option.map(recipient) ?? "")?",
            isPresented: Binding(get: { option != nil }, set: { if !$0 { option = nil } }),
            presenting: option
        ) { option in
            Button("Send copies and use") { onConfirm(option) }
            Button("Cancel", role: .cancel) {}
        } message: { option in
            Text(String(localized: """
            \(recipient(option)) will receive the small copy of every image Omnesis keeps, including phone photos, \
            pictures from messages, email and files, and web page screenshots, and the words you search for. \
            Originals are not sent.
            """))
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Image search — every state") {
    ScrollView {
        VStack(spacing: 12) {
            ImageSearchProgressCard(status: PhotoCopiesPreview.noModel)
            ImageSearchProgressCard(status: PhotoCopiesPreview.remote)
            ImageSearchProgressCard(status: PhotoCopiesPreview.ready)
            ImageSearchProgressCard(status: ImageSearchStatus(
                state: .unavailable,
                model: "studio/Qwen3-VL-Embedding-2B",
                images: 3410,
                bytes: 221_600_000,
                reason: "Studio could not be reached."
            ))
        }
        .padding()
    }
    .background(Theme.bgPrimary)
}
#endif
#endif

extension ModelManagement {
    /// The host that would receive the small copies if `option` served image
    /// search, or nil when it runs on the gateway's own machine.
    static func imageCopiesRecipient(_ option: PickerOption, overview: ModelsOverview) -> String? {
        guard case .assign(let value) = option.apply,
              let key = value.split(separator: "/", maxSplits: 1).first.map(String.init) else { return nil }
        guard let url = overview.inference.backends[key]?.url, let host = URL(string: url)?.host else { return key }
        return DecisionModelSetup.isLoopback(url) ? nil : host
    }
}
