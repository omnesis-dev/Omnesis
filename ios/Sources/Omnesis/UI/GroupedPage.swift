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
            // A page starts at one distance from its bar, whether a header or a group comes first.
            .contentMargins(.top, Theme.Spacing.md, for: .scrollContent)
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
    /// When the caption says that something needs attention.
    var captionColor = Theme.textSecondary
    /// When the value is what a tap changes.
    var valueColor = Theme.textSecondary

    var body: some View {
        if let symbol {
            Label { text } icon: { Image(systemName: symbol).foregroundStyle(symbolColor) }
        } else {
            text
        }
    }

    private var text: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let value {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Theme.Spacing.md) {
                        name
                        Spacer(minLength: 0)
                        Text(value).foregroundStyle(valueColor)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        name
                        Text(value).font(.subheadline).foregroundStyle(valueColor)
                    }
                }
            } else {
                name
            }
            if let caption {
                Text(caption).font(.footnote).foregroundStyle(captionColor)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    private var name: some View {
        Text(title).foregroundStyle(titleColor)
    }
}

/// A sheet made of groups of rows. Cancel leads its bar, and its one action, when it has one, trails it.
@available(iOS 17.0, *)
struct GroupedSheet<Content: View>: View {
    struct Confirm {
        let title: String
        var enabled = true
        let action: () -> Void
    }

    let title: String
    var confirm: Confirm?
    /// A change is being made: nothing on the sheet answers until it ended.
    var busy = false
    var detents: Set<PresentationDetent> = [.large]
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form { content() }
                .groupedPage()
                .disabled(busy)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(String(localized: "Cancel")) { dismiss() }.disabled(busy)
                    }
                    if let confirm {
                        ToolbarItem(placement: .confirmationAction) {
                            if busy {
                                ProgressView()
                            } else {
                                Button(confirm.title, action: confirm.action).disabled(!confirm.enabled)
                            }
                        }
                    }
                }
        }
        .interactiveDismissDisabled(busy)
        .omnesisColorScheme()
        .presentationDetents(detents)
        .presentationDragIndicator(.visible)
    }
}

/// One choice of a group where exactly one is made: a mark at the end of the chosen row.
@available(iOS 17.0, *)
struct GroupedChoice<Label: View>: View {
    let selected: Bool
    let choose: () -> Void
    @ViewBuilder var label: () -> Label

    var body: some View {
        Button(action: choose) {
            HStack(spacing: Theme.Spacing.md) {
                label()
                Spacer(minLength: 0)
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .opacity(selected ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A row that shows or hides the rows under it: details that few people need. Its chevron is the one of a row that
/// opens a page, pointing down or up.
@available(iOS 17.0, *)
struct GroupedDisclosure<Label: View, Content: View>: View {
    /// Given when the page has to know, or decide, whether the rows are shown.
    var isExpanded: Binding<Bool>?
    /// Names the row for a test.
    var identifier = ""
    @ViewBuilder var content: () -> Content
    @ViewBuilder var label: () -> Label
    @State private var open = false

    private var shown: Bool {
        isExpanded?.wrappedValue ?? open
    }

    var body: some View {
        Button {
            withAnimation {
                if let isExpanded { isExpanded.wrappedValue.toggle() } else { open.toggle() }
            }
        } label: {
            HStack(spacing: Theme.Spacing.md) {
                label().foregroundStyle(Theme.textPrimary)
                Spacer(minLength: 0)
                Image(systemName: shown ? "chevron.up" : "chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(shown ? String(localized: "Expanded") : String(localized: "Collapsed"))
        .accessibilityIdentifier(identifier)
        if shown { content() }
    }
}

/// A row that opens a page this screen pushes itself, with the chevron a `NavigationLink` would draw.
@available(iOS 17.0, *)
struct GroupedOpenRow<Label: View>: View {
    let open: () -> Void
    @ViewBuilder var label: () -> Label

    var body: some View {
        Button(action: open) {
            HStack(spacing: Theme.Spacing.md) {
                label()
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
#endif
