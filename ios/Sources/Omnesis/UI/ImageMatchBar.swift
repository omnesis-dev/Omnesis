// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Above the results: how many pictures match when the top of the list shows
/// fewer than that, and the way to see only those, then everything again.
@available(iOS 17.0, *)
struct ImageMatchBar: View {
    /// Nil when there is nothing to offer.
    let matches: Int?
    let imagesOnly: Bool
    let onChange: (Bool) -> Void

    var body: some View {
        if imagesOnly || matches != nil {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.Spacing.sm) {
                    label
                    Spacer(minLength: Theme.Spacing.sm)
                    button
                }
                VStack(alignment: .leading, spacing: 4) {
                    label
                    button
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.bottom, Theme.Spacing.sm)
            .accessibilityIdentifier("search.imageMatches")
        }
    }

    private var label: some View {
        text
            .scaledFont(size: 13)
            .foregroundStyle(Theme.textSecondary)
    }

    private var text: Text {
        guard !imagesOnly, let matches else { return Text(String(localized: "Showing only pictures")) }
        return Text(matches == 1
            ? String(localized: "1 picture matches")
            : String(localized: "\(matches.formatted()) pictures match"))
    }

    private var button: some View {
        Button {
            onChange(!imagesOnly)
        } label: {
            (imagesOnly ? Text(String(localized: "Show all results")) : Text(String(localized: "Show only pictures")))
                .scaledFont(size: 13, weight: .medium)
                .foregroundStyle(Theme.accent)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Search — pictures match") {
    VStack {
        ImageMatchBar(matches: 12, imagesOnly: false) { _ in }
        ImageMatchBar(matches: nil, imagesOnly: true) { _ in }
    }
    .background(Theme.bgPrimary)
}
#endif
#endif
