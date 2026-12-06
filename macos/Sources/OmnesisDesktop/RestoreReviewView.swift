// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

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
                ForEach(Array(review.modelAssignments.keys.sorted().enumerated()), id: \.element) { index, role in
                    if index > 0 { DesktopRowSeparator() }
                    DesktopSettingsRow(
                        title: role.replacingOccurrences(of: "-", with: " ").capitalized,
                        detail: review.modelAssignments[role].flatMap { $0 } ?? "Not used",
                        symbol: "sparkles"
                    )
                }
                if review.modelAssignments.isEmpty {
                    DesktopSettingsRow(title: "No model choices were saved", symbol: "sparkles")
                }
                DesktopRowSeparator()
                ForEach(Array(review.storageRetention.prefix(50).enumerated()), id: \.offset) { index, rule in
                    if index > 0 { DesktopRowSeparator() }
                    DesktopSettingsRow(
                        title: sourceName(rule.sourceId),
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

    private func sourceName(_ id: String) -> String {
        guard let source = store.sources.first(where: { $0.id == id }) else { return "A source that is no longer connected" }
        let descriptor = store.descriptors.first(where: { $0.id == source.type })
        let name = descriptor?.name ?? "A connected source"
        return DesktopSourceText.account(source, descriptor: descriptor).map { "\(name) · \($0)" } ?? name
    }
}
