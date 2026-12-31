// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The work waiting for a model, on its page: how much, how far it has got
/// where there is a total, and why it stands still.
@available(iOS 17.0, *)
struct ModelPendingRows: View {
    let pending: ModelPending
    /// Whether the page says beside this that the work goes on by itself, or what the owner must do first.
    var saysItContinues = false

    private var pausedNote: String? {
        saysItContinues ? nil : pending.pausedNote
    }

    var body: some View {
        if let headline = pending.headline {
            VStack(alignment: .leading, spacing: 8) {
                Text(headline)
                    .font(.body)
                    .foregroundStyle(pending.state == .idle ? Theme.textSecondary : Theme.textPrimary)
                if let fraction = pending.fraction {
                    ProgressView(value: fraction)
                        .tint(pending.state == .paused ? Theme.warning : Theme.accent)
                        .accessibilityLabel(headline)
                        .accessibilityValue(pending.progress ?? "")
                }
                if pending.progress != nil || pausedNote != nil || pending.countNote != nil {
                    VStack(alignment: .leading, spacing: 4) {
                        if let progress = pending.progress { Text(progress) }
                        if let note = pausedNote { Text(note).foregroundStyle(Theme.warning) }
                        if let note = pending.countNote { Text(note) }
                    }
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("models.pending.\(pending.role)")
        }
    }
}

/// How far a model that works through the kept pictures has got: the work
/// waiting for it in place of its own `progress`, or under what else its page
/// leads with.
@available(iOS 17.0, *)
struct PictureProgressRows<Progress: View>: View {
    let pending: ModelPending?
    /// Whether `progress` counts pictures, rather than saying why none are read.
    let counts: Bool
    /// Whether the page says that the work goes on by itself, or what the owner must do first.
    var saysItContinues = false
    @ViewBuilder let progress: Progress

    var body: some View {
        let waiting = pending?.hasWork == true ? pending : nil
        if !counts || waiting == nil { progress }
        if let waiting { ModelPendingRows(pending: waiting, saysItContinues: saysItContinues) }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Waiting work — every state") {
    Form {
        ForEach(ModelPendingPreview.Scenario.allCases, id: \.self) { scenario in
            Section {
                ForEach(ModelPendingPreview.pending(scenario), id: \.role) { ModelPendingRows(pending: $0) }
            }
            .groupedRows()
        }
    }
    .groupedPage()
}
#endif
#endif
