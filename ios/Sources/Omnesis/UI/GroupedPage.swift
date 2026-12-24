// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The layout of a page made of groups of rows: Settings, and every page that manages one thing.
///
/// The page is a `Form` with one background. What the page is about stands directly on that background in a
/// `PageHeader`; everything else is a `Section` of rows on the raised surface. The system draws the hairlines, which
/// start at a row's text and leave out the last row. What cannot be undone is alone in the last section.
@available(iOS 17.0, *)
extension View {
    /// Applied to the page's `Form`.
    func groupedPage() -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .tint(Theme.accent)
    }

    /// Applied to each `Section` of a grouped page.
    func groupedRows() -> some View {
        listRowBackground(Theme.bgSecondary)
            .listRowSeparatorTint(Theme.border)
    }
}

/// What a page is about: its name, how it is doing, and the sentence the owner knows it by.
@available(iOS 17.0, *)
struct PageHeader<Status: View>: View {
    let title: String
    var detail: String?
    @ViewBuilder var status: () -> Status

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(title)
                .font(.title2.weight(.semibold))
                .foregroundStyle(Theme.textPrimary)
                .accessibilityAddTraits(.isHeader)
            status()
            if let detail {
                Text(detail).font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.xs, bottom: 0, trailing: Theme.Spacing.xs))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}

@available(iOS 17.0, *)
extension PageHeader where Status == EmptyView {
    init(title: String, detail: String? = nil) {
        self.init(title: title, detail: detail) { EmptyView() }
    }
}

/// How the thing on the page is doing: a dot and a word in the same colour.
@available(iOS 17.0, *)
struct StatusLine: View {
    let text: String
    let color: Color

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7).accessibilityHidden(true)
            Text(text).font(.subheadline.weight(.medium)).foregroundStyle(color)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The content of one row: a thin symbol when the group uses them, what it is, and one quiet line under it.
/// A `NavigationLink` around it adds the chevron; a `Button` around it does not.
@available(iOS 17.0, *)
struct GroupedRow: View {
    let title: String
    var caption: String?
    var symbol: String?
    var value: String?
    var titleColor = Theme.textPrimary
    var symbolColor = Theme.accent

    var body: some View {
        if let symbol {
            Label { text } icon: { Image(systemName: symbol).foregroundStyle(symbolColor) }
        } else {
            text
        }
    }

    private var text: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Theme.Spacing.md) {
                words
                Spacer(minLength: 0)
                if let value { Text(value).foregroundStyle(Theme.textSecondary) }
            }
            VStack(alignment: .leading, spacing: 2) {
                words
                if let value { Text(value).font(.subheadline).foregroundStyle(Theme.textSecondary) }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).foregroundStyle(titleColor)
            if let caption {
                Text(caption).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
#endif
