// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How often the owner and this person are in touch, recently and overall.
@available(iOS 17.0, *)
struct PersonInteractionCard: View {
    let person: PersonDetail

    var body: some View {
        FlatSection("Interaction") {
            HStack(alignment: .top, spacing: Theme.Spacing.lg) {
                statBlock(
                    label: "Recent score",
                    value: scoreText(person.interactionScoreRecent),
                    detail: split(person.inboundScoreRecent, person.outboundScoreRecent)
                )
                statBlock(
                    label: "Lifetime score",
                    value: scoreText(person.interactionScore),
                    detail: split(person.inboundScore, person.outboundScore)
                )
                statBlock(
                    label: "Exchanges",
                    value: edgesText
                )
            }
        }
    }

    private func statBlock(label: String, value: String, detail: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .scaledFont(size: 14, weight: .semibold)
                .foregroundStyle(Theme.textPrimary)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 10)
                .foregroundStyle(Theme.textMuted)
            if let detail {
                Text(detail)
                    .scaledFont(size: 10)
                    .foregroundStyle(Theme.textMuted)
                    .monospacedDigit()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func scoreText(_ score: Double?) -> String {
        guard let score else { return "—" }
        return String(format: "%.3f", score)
    }

    /// How much of a score came from them and how much from the owner.
    private func split(_ inbound: Double?, _ outbound: Double?) -> String? {
        guard inbound != nil || outbound != nil else { return nil }
        return String(localized: "in \(scoreText(inbound ?? 0)) · out \(scoreText(outbound ?? 0))")
    }

    private var edgesText: String {
        let inbound = person.inboundCount ?? 0
        let outbound = person.outboundCount ?? 0
        return "\(inbound) in / \(outbound) out"
    }
}
#endif
