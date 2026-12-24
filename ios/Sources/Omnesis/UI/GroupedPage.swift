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
    /// Applied to the page's `Form`. The system already leaves room over a first group's heading, so a page that starts
    /// with one adds none of its own.
    func groupedPage(startsWithHeading: Bool = false) -> some View {
        scrollContentBackground(.hidden)
            .contentMargins(.top, startsWithHeading ? 0 : Theme.Spacing.sm, for: .scrollContent)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .tint(Theme.accent)
    }

    /// The search field and choices over a page's groups, on the page's background. They stand in a header because the
    /// system rounds off the corners of whatever is in a section's rows.
    func groupedPageControls() -> some View {
        Section {} header: {
            frame(maxWidth: .infinity, alignment: .leading)
                .textCase(nil)
                .font(.body)
                .listRowInsets(EdgeInsets())
        }
    }

    /// The raised surface of a group on a page that is not a `Form`, in the shape the system gives a form's groups.
    func groupedSurface() -> some View {
        var radius: CGFloat = 10
        if #available(iOS 26.0, *) { radius = 26 }
        return frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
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
        .listRowInsets(EdgeInsets(top: 0, leading: Theme.Spacing.lg, bottom: Theme.Spacing.xs, trailing: Theme.Spacing.lg))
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

/// The heading over a group of rows, in sentence case, with how many rows it holds when that helps.
@available(iOS 17.0, *)
struct GroupHeading: View {
    let title: String
    var count: Int?

    init(_ title: String, count: Int? = nil) {
        self.title = title
        self.count = count
    }

    var body: some View {
        Text(verbatim: count.map { "\(title) · \($0.formatted())" } ?? title)
            .font(.subheadline)
            .foregroundStyle(Theme.textSecondary)
            .textCase(nil)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A row that runs something at once and shows its progress in place. It opens nothing, so it has no chevron.
@available(iOS 17.0, *)
struct GroupedAction: View {
    let title: String
    var symbol: String?
    var caption: String?
    var running = false
    var destructive = false
    let action: () -> Void

    private var tint: Color {
        destructive ? Theme.danger : Theme.accent
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.md) {
                GroupedRow(title: title, caption: caption, symbol: symbol, titleColor: tint, symbolColor: tint)
                Spacer(minLength: 0)
                if running { ProgressView().controlSize(.small) }
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
    }
}

/// A row that opens a page, for a page whose own controller decides what opens.
@available(iOS 17.0, *)
struct GroupedLink: View {
    let title: String
    var symbol: String?
    var caption: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.md) {
                GroupedRow(title: title, caption: caption, symbol: symbol)
                Spacer(minLength: 0)
                GroupedChevron()
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
    }
}

/// A row that opens in place, and the rows it opens: what only somebody looking into the thing needs.
@available(iOS 17.0, *)
struct GroupedDetails<Content: View>: View {
    let title: String
    var symbol: String?
    var identifier = ""
    @Binding var isOpen: Bool
    @ViewBuilder var content: () -> Content

    var body: some View {
        Button {
            withAnimation { isOpen.toggle() }
        } label: {
            HStack(spacing: Theme.Spacing.md) {
                GroupedRow(title: title, symbol: symbol)
                Spacer(minLength: 0)
                GroupedChevron().rotationEffect(.degrees(isOpen ? 90 : 0))
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .accessibilityValue(String(localized: isOpen ? "Expanded" : "Collapsed"))
        .accessibilityIdentifier(identifier)
        if isOpen { content() }
    }
}

/// The mark of a row that opens a page.
@available(iOS 17.0, *)
struct GroupedChevron: View {
    var body: some View {
        Image(systemName: "chevron.right")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.textMuted)
            .accessibilityHidden(true)
    }
}

/// How something the owner just asked for went, on the group it belongs to.
@available(iOS 17.0, *)
struct GroupedOutcome: View {
    let text: String
    var failed = false

    var body: some View {
        SymbolRow(symbol: failed ? "exclamationmark.triangle" : "checkmark.circle") { Text(text) }
            .font(.subheadline)
            .foregroundStyle(failed ? Theme.danger : Theme.success)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A symbol and the text beside it. The system's label wraps the text back under the symbol at the largest text sizes,
/// so there the two stand in columns of their own.
@available(iOS 17.0, *)
private struct SymbolRow<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let symbol: String
    var symbolColor: Color?
    @ViewBuilder let content: () -> Content

    var body: some View {
        if typeSize.isAccessibilitySize {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.md) {
                image
                content()
            }
        } else {
            Label { content() } icon: { image }
        }
    }

    @ViewBuilder private var image: some View {
        if let symbolColor {
            Image(systemName: symbol).foregroundStyle(symbolColor)
        } else {
            Image(systemName: symbol)
        }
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
            SymbolRow(symbol: symbol, symbolColor: symbolColor) { text }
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
