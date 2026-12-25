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
            .contentMargins(.top, startsWithHeading ? 0 : Theme.Spacing.md, for: .scrollContent)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .tint(Theme.accent)
    }

    /// Applied to each `Section` of a grouped page.
    func groupedRows() -> some View {
        listRowBackground(Theme.bgSecondary)
            .listRowSeparatorTint(Theme.border)
    }

    /// Leaves out the hairline under a row while the row below only says what is wrong with it, or how it went.
    func joinedBelow(_ joined: Bool) -> some View {
        listRowSeparator(joined ? .hidden : .automatic, edges: .bottom)
    }

    /// The row below a `joinedBelow` one.
    func joinedAbove() -> some View {
        listRowSeparator(.hidden, edges: .top)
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

    /// Starts the hairline under a row at the row's edge, for a row with an icon followed by rows without one.
    func hairlineFromEdge() -> some View {
        alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
    }

    /// Text that stands on the page itself rather than on the raised surface of a group.
    func pageHeaderRow() -> some View {
        fixedSize(horizontal: false, vertical: true)
            // One line of text stands as high as a longer header does, not in the middle of the least height of a row.
            .frame(maxWidth: .infinity, minHeight: Theme.tapTarget - 2 * Theme.Spacing.xs, alignment: .topLeading)
            // In line with the text of the rows below, and clear of the rounded corners the system clips a section to.
            .listRowInsets(EdgeInsets(
                top: Theme.Spacing.xs, leading: Theme.Spacing.lg, bottom: Theme.Spacing.xs, trailing: Theme.Spacing.lg
            ))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }

    /// A page's own button, as wide as the groups around it.
    func pageButtonRow() -> some View {
        listRowInsets(EdgeInsets(top: Theme.Spacing.xs, leading: 0, bottom: Theme.Spacing.xs, trailing: 0))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }

    /// The surface and the corners of a group, for a page that scrolls cards rather than the sections of a `Form`.
    func groupedCard() -> some View {
        frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.bgSecondary)
            .clipShape(RoundedRectangle(cornerRadius: groupedCornerRadius, style: .continuous))
    }
}

/// The corners the system gives a section of a `Form`.
private var groupedCornerRadius: CGFloat {
    if #available(iOS 26.0, *) { 26 } else { 10 }
}

/// What a page is about: its name, how it is doing, and the sentence the owner knows it by.
@available(iOS 17.0, *)
struct PageHeader<Status: View>: View {
    /// Empty when `status` is itself what stands out, as a large number does.
    let title: String
    var detail: String?
    @ViewBuilder var status: () -> Status

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if !title.isEmpty {
                Text(title)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
            }
            status()
            if let detail {
                Text(detail).font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
        }
        .pageHeaderRow()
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
        HStack(alignment: .top, spacing: 6) {
            // As tall as one line of the text, so the dot stands beside the first line at any text size.
            Text(verbatim: " ")
                .font(.subheadline.weight(.medium))
                .frame(width: 7)
                .overlay { Circle().fill(color).frame(width: 7, height: 7) }
                .accessibilityHidden(true)
            Text(text).font(.subheadline.weight(.medium)).foregroundStyle(color)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The heading over a group of rows, in sentence case, with how many rows it holds when that helps. The system gives
/// it the look of every other section heading.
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
            .textCase(nil)
            .accessibilityAddTraits(.isHeader)
    }
}
#endif
