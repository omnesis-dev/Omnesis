// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A merge or an unmerge in progress, or how the last one ended.
@available(iOS 17.0, *)
struct PersonMergeStatus: View {
    let model: PersonMergeModel

    var body: some View {
        if let progress = model.progress {
            HStack(spacing: Theme.Spacing.sm) {
                ProgressView().controlSize(.small)
                Text(progress == .applying ? String(localized: "Merging…") : String(localized: "Splitting them again…"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
            }
        } else if let notice = model.notice {
            HStack(alignment: .top, spacing: Theme.Spacing.sm) {
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    switch notice {
                    case .stillApplying:
                        lines(
                            title: String(localized: "Merged, still updating"),
                            tint: Theme.textPrimary,
                            body: String(localized: "This page should show it within a minute. Open it again to check.")
                        )
                    case .deleteFailed(let error):
                        lines(
                            title: String(localized: "Couldn’t undo the merge"),
                            tint: Theme.danger,
                            body: peopleActionError(error)
                        )
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button(action: model.dismissNotice) {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.textMuted)
                        .frame(width: Theme.tapTarget, height: Theme.tapTarget)
                }
                .accessibilityLabel(String(localized: "Dismiss"))
            }
            .padding(.leading, Theme.Spacing.md)
            .padding(.vertical, Theme.Spacing.sm)
            .mergeCard()
        }
    }

    @ViewBuilder
    private func lines(title: String, tint: Color, body: String) -> some View {
        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(tint)
        Text(body)
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Why a person was merged into somebody else, or, for a person merged with nobody, the merges that name them and are
/// waiting for the other side to turn up.
@available(iOS 17.0, *)
struct PersonMergeRules: View {
    let rules: [MergeRule]
    let dormant: Bool
    let enabled: Bool
    let onDelete: (MergeRule) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(dormant ? String(localized: "Waiting to be merged") : String(localized: "Why they were merged"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.textPrimary)
            if dormant {
                Text(String(localized: "Omnesis will merge them once it finds the other person."))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(rules.enumerated()), id: \.element.id) { index, rule in
                if index > 0 { Divider().overlay(Theme.border) }
                row(rule)
            }
        }
        .padding(Theme.Spacing.md)
        .mergeCard()
    }

    private func row(_ rule: MergeRule) -> some View {
        let winnerIsA = rule.winnerSide != "b"
        let loser = winnerIsA ? rule.sideB : rule.sideA
        let winner = winnerIsA ? rule.sideA : rule.sideB
        return VStack(alignment: .leading, spacing: 2) {
            Text(String(localized: "\(loser.alias) is the same person as \(winner.alias)"))
                .font(.subheadline)
                .foregroundStyle(Theme.textPrimary)
            if let reason = rule.reason?.nilIfBlank {
                Text(reason).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            // Omnesis found this one by itself, so taking it back also stops it being found again.
            Button(rule.kind == "system" ? String(localized: "Not the same person") : String(localized: "Undo this merge")) {
                onDelete(rule)
            }
            .buttonStyle(.plain)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(enabled ? Theme.danger : Theme.textMuted)
            .frame(minHeight: Theme.tapTarget)
            .disabled(!enabled)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

@available(iOS 17.0, *)
extension View {
    func mergeCard() -> some View {
        frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.bgSecondary)
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.large).stroke(Theme.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
    }
}
#endif
