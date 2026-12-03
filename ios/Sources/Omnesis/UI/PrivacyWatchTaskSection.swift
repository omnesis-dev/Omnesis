// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Claude scheduled task an agent supplied as its watch's destination, on
/// the watch request: its trigger id and the connection allowed to ask about
/// each firing. The task's token never reaches the app.
@available(iOS 17.0, *)
struct PrivacyWatchTaskSection: View {
    let task: PrivacyWatchTaskDestination

    var body: some View {
        let copy = PrivacyWatchTaskCopy(task)
        FlatSection("Delivers to a Claude scheduled task") {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Text(task.triggerId)
                    .font(.system(size: 13, design: .monospaced))
                    .foregroundStyle(Theme.textPrimary)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("privacy-watch-task-trigger")
                Text(copy.explanation)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(copy.asker)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(copy.state)
                    .scaledFont(size: 12)
                    .foregroundStyle(task.awaitingOwner ? Theme.warning : Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.md)
            .background(Theme.bgSecondary)
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.medium)
                    .stroke(Theme.border, lineWidth: 1)
            }
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
        }
    }
}
#endif
