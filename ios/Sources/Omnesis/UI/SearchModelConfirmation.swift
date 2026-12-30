// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension ModelManagement {
    static let searchRole = "embedder"

    /// What the owner agrees to before a search model is used.
    struct SearchModelQuestion: Equatable {
        let title: String
        let message: String
    }

    /// Nil when nothing needs saying: the model already in use, or a first
    /// one that runs on the gateway's own machine.
    static func searchModelQuestion(
        _ option: PickerOption,
        capabilityRole: String,
        currentlyConfigured: Bool,
        overview: ModelsOverview
    )
        -> SearchModelQuestion? {
        guard capabilityRole == searchRole, !isPicked(option, capabilityRole: capabilityRole, overview: overview) else { return nil }
        let recipient = imageCopiesRecipient(option, overview: overview)
        let lines = [
            recipient.map { String(localized: "\($0) receives your documents as Omnesis prepares them for search.") },
            currentlyConfigured ? String(localized: """
            Omnesis prepares everything in your library again for this model. Search keeps working while it does.
            """) : nil,
        ].compactMap(\.self)
        guard !lines.isEmpty else { return nil }
        return SearchModelQuestion(
            title: recipient.map { String(localized: "Send information to \($0)?") } ?? String(localized: "Use \(option.label)?"),
            message: lines.joined(separator: " ")
        )
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Asked before another search model is used.
@available(iOS 17.0, *)
struct SearchModelConfirmation: ViewModifier {
    @Binding var option: ModelManagement.PickerOption?
    let question: (ModelManagement.PickerOption) -> ModelManagement.SearchModelQuestion?
    let onConfirm: (ModelManagement.PickerOption) -> Void

    func body(content: Content) -> some View {
        content.alert(
            option.flatMap(question)?.title ?? "",
            isPresented: Binding(get: { option != nil }, set: { if !$0 { option = nil } }),
            presenting: option
        ) { option in
            Button(String(localized: "Use this model")) { onConfirm(option) }
            Button("Cancel", role: .cancel) {}
        } message: { option in
            Text(question(option)?.message ?? "")
        }
    }
}
#endif
