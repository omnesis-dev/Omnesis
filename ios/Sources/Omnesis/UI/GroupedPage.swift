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

    /// Text that stands on the page itself rather than on the raised surface of a group.
    func pageHeaderRow() -> some View {
        fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            // In line with the text of the rows below, and clear of the rounded corners the system clips a section to.
            .listRowInsets(EdgeInsets(
                top: Theme.Spacing.xs, leading: Theme.Spacing.lg, bottom: Theme.Spacing.xs, trailing: Theme.Spacing.lg
            ))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }

    /// Starts the hairline under a row at the row's edge, for a row with an icon followed by rows without one.
    func hairlineFromEdge() -> some View {
        alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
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

/// A row that does something at once: a spinner while it runs, and no chevron, since no page opens.
@available(iOS 17.0, *)
struct GroupedActionRow: View {
    let title: String
    var caption: String?
    var symbol: String?
    var value: String?
    var destructive = false
    var running = false
    let action: () -> Void

    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.md) {
                GroupedRow(
                    title: title,
                    caption: caption,
                    symbol: symbol,
                    value: value,
                    titleColor: color,
                    symbolColor: color
                )
                if running { ProgressView().controlSize(.small) }
            }
            .frame(minHeight: 28)
            .contentShape(.rect)
        }
        .disabled(running)
    }

    private var color: Color {
        if !enabled, !running { return Theme.textMuted }
        return destructive ? Theme.danger : Theme.accent
    }
}

/// One of several answers in a group: the picked one has a checkmark.
@available(iOS 17.0, *)
struct GroupedChoiceRow: View {
    let title: String
    var caption: String?
    /// A caution under the caption, when there is one.
    var note: String?
    let selected: Bool
    let onSelect: () -> Void

    var body: some View {
        Button(action: onSelect) {
            HStack(spacing: Theme.Spacing.md) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(Theme.textPrimary)
                    if let caption { Text(caption).font(.footnote).foregroundStyle(Theme.textSecondary) }
                    if let note { Text(note).font(.footnote).foregroundStyle(Theme.warning) }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "checkmark")
                    .fontWeight(.semibold)
                    .foregroundStyle(Theme.accent)
                    .opacity(selected ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 28)
            .contentShape(.rect)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// What an action did, or why it did not work, in the footer of the group that holds it.
struct ActionOutcome: Equatable {
    let text: String
    var failed = false
}

@available(iOS 17.0, *)
struct ActionOutcomeLine: View {
    let outcome: ActionOutcome

    var body: some View {
        Label(outcome.text, systemImage: outcome.failed ? "exclamationmark.triangle.fill" : "checkmark.circle")
            .foregroundStyle(outcome.failed ? Theme.danger : Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The filled button at the foot of a grouped sheet.
struct GroupedSheetConfirm {
    let title: String
    var destructive = false
    var enabled = true
    let action: () -> Void
}

/// A question asked over a page: its title, groups of rows, Cancel at the top and the one filled button at the foot.
@available(iOS 17.0, *)
struct GroupedSheet<Content: View>: View {
    let title: String
    let cancelTitle: String
    var confirm: GroupedSheetConfirm?
    var detents: Set<PresentationDetent> = [.medium, .large]
    @ViewBuilder let content: Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form { content }
                .groupedPage()
                .scrollDismissesKeyboard(.interactively)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(cancelTitle) { dismiss() }.tint(Theme.textSecondary)
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if let confirm {
                        Button(confirm.title, action: confirm.action)
                            .buttonStyle(GroupedConfirmButtonStyle(destructive: confirm.destructive))
                            .disabled(!confirm.enabled)
                            .padding(.horizontal, Theme.Spacing.lg)
                            .padding(.vertical, Theme.Spacing.md)
                            .background(Theme.bgPrimary)
                    }
                }
        }
        .tint(Theme.accent)
        .omnesisColorScheme()
        .presentationDetents(detents)
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.bgPrimary)
    }
}

/// The filled button of a grouped sheet, red when it takes something away.
@available(iOS 17.0, *)
struct GroupedConfirmButtonStyle: ButtonStyle {
    var destructive = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(enabled ? Theme.bgPrimary : Theme.textMuted)
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(
                enabled ? (destructive ? Theme.danger : Theme.accent) : Theme.bgSecondary,
                in: Capsule()
            )
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}

/// The other way on, beside a page's filled button: the same shape, outlined.
@available(iOS 17.0, *)
struct GroupedSecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(enabled ? Theme.accent : Theme.textMuted)
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, Theme.Spacing.sm)
            .frame(maxWidth: .infinity, minHeight: 50)
            .overlay { Capsule().strokeBorder(Theme.border, lineWidth: 1) }
            .contentShape(.capsule)
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}
#endif
