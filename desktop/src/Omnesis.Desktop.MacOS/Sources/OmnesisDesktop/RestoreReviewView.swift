// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

extension DesktopRestoreReview {
    /// The kinds of work that had a model of their own; the others had nothing to turn back on.
    var chosenModels: [(role: String, model: String)] {
        modelAssignments.keys.sorted().compactMap { role in
            modelAssignments[role].flatMap { $0 }.map { (role, $0) }
        }
    }
}

/// The model and history choices a backup carried, shown for reference; restoring turns none back on.
struct DesktopRestoreReviewView: View {
    @Environment(DesktopStore.self) private var store
    let review: DesktopRestoreReview
    var body: some View {
        DesktopSection(
            title: "Choices saved before restoring",
            footnote: "Restoring doesn’t turn these back on. Choose models and how long information is kept in Settings."
        ) {
            DesktopRowGroup {
                let chosen = review.chosenModels
                ForEach(Array(chosen.enumerated()), id: \.element.role) { index, choice in
                    if index > 0 { DesktopRowSeparator() }
                    DesktopSettingsRow(
                        title: choice.role.replacingOccurrences(of: "-", with: " ").capitalized,
                        detail: choice.model,
                        symbol: "sparkles"
                    )
                }
                if chosen.isEmpty {
                    DesktopSettingsRow(title: "No model choices were saved", symbol: "sparkles")
                }
                DesktopRowSeparator()
                ForEach(Array(review.storageRetention.prefix(50).enumerated()), id: \.offset) { index, rule in
                    if index > 0 { DesktopRowSeparator() }
                    DesktopSettingsRow(
                        title: store.restoredSourceName(rule.sourceId),
                        detail: "Removed history after \(rule.maxAgeDays.formatted()) days",
                        symbol: "clock.arrow.circlepath"
                    )
                }
                if review.storageRetention.count > 50 {
                    DesktopSettingsRow(
                        title: "\(review.storageRetention.count - 50) more sources",
                        detail: "Automatic removal stays paused for every source.",
                        symbol: "ellipsis"
                    )
                } else if review.storageRetention.isEmpty {
                    DesktopSettingsRow(title: "No source removed older history", symbol: "clock.arrow.circlepath")
                }
                DesktopRowSeparator()
                DesktopSettingsRow(
                    title: "Activity history",
                    detail: review.activityRetention.maxAge ?? "Kept without an age limit",
                    symbol: "list.bullet"
                )
            }
        }
    }
}

extension DesktopStore {
    /// What to call a source a backup names. Before the restored library's own sources are known,
    /// its kind is all there is to say; only a loaded list can show that it is gone.
    func restoredSourceName(_ id: String) -> String {
        guard let source = sources.first(where: { $0.id == id }) else {
            return sourcesLoaded ? "A source that is no longer connected" : sourceIdentity(id).name
        }
        let name = sourceIdentity(source.id, sourceType: source.type).name
        return sourceAccount(source).map { "\(name) · \($0)" } ?? name
    }
}
