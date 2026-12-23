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
                Text(progress == .applying ? String(localized: "Applying merge…") : String(localized: "Updating merge state…"))
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textSecondary)
            }
        } else if let notice = model.notice {
            HStack(alignment: .top, spacing: Theme.Spacing.sm) {
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    switch notice {
                    case .stillApplying:
                        lines(
                            title: String(localized: "Merge recorded — still applying"),
                            tint: Theme.textPrimary,
                            body: String(
                                // swiftlint:disable:next line_length
                                localized: "The merge was recorded, but it has not shown up yet. It should within a minute. Open this page again to check."
                            )
                        )
                    case .deleteFailed(let error):
                        lines(
                            title: String(localized: "Couldn't delete the merge rule"),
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
        Text(title).scaledFont(size: 13, weight: .semibold).foregroundStyle(tint)
        Text(body)
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The rules behind a merged-away person, or, on a person nothing is merged
/// with, the rules that name one of their aliases and match nobody else at the
/// moment.
@available(iOS 17.0, *)
struct PersonMergeRules: View {
    let rules: [MergeRule]
    let dormant: Bool
    let enabled: Bool
    let onDelete: (MergeRule) -> Void

    private var title: String {
        if dormant { return String(localized: "Merge rules touching this person") }
        return rules.count == 1
            ? String(localized: "Caused by rule:")
            : String(localized: "Caused by \(rules.count) rules:")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(title)
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
            if dormant {
                Text(String(
                    localized: "Rules reference this person's aliases but no other person currently matches the other side (dormant)."
                ))
                .scaledFont(size: 11)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(rules) { rule in
                Divider().overlay(Theme.borderLight)
                row(rule)
            }
        }
        .padding(Theme.Spacing.md)
        .mergeCard()
    }

    private func row(_ rule: MergeRule) -> some View {
        let winnerIsA = rule.winnerSide != "b"
        return HStack(spacing: Theme.Spacing.sm) {
            VStack(alignment: .leading, spacing: 2) {
                MergeRuleSides(loser: winnerIsA ? rule.sideB : rule.sideA, winner: winnerIsA ? rule.sideA : rule.sideB)
                if let reason = rule.reason?.nilIfBlank {
                    Text(reason)
                        .scaledFont(size: 11)
                        .italic()
                        .foregroundStyle(Theme.textMuted)
                        .lineLimit(3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // A rule the gateway detected by itself is vetoed, so it is not detected again.
            Button(rule.kind == "system" ? String(localized: "Veto") : String(localized: "Remove")) { onDelete(rule) }
                .scaledFont(size: 13, weight: .semibold)
                .foregroundStyle(enabled ? Theme.danger : Theme.textMuted)
                .frame(minWidth: Theme.tapTarget, minHeight: Theme.tapTarget)
                .disabled(!enabled)
        }
    }
}

/// `loser → winner`, one alias per line so long addresses stay readable.
@available(iOS 17.0, *)
struct MergeRuleSides: View {
    let loser: MergeRuleSide
    let winner: MergeRuleSide

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(loser.alias).foregroundStyle(Theme.textSecondary)
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.xs) {
                Image(systemName: "arrow.right")
                    .font(.system(size: 10))
                    .foregroundStyle(Theme.textMuted)
                Text(winner.alias).foregroundStyle(Theme.textPrimary)
            }
        }
        .scaledFont(size: 12, design: .monospaced)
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
