// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The content of one row: a thin symbol when the group uses them, what it is, and one quiet line under it.
/// A `NavigationLink` around it adds the chevron; a `Button` around it does not.
@available(iOS 17.0, *)
struct GroupedRow: View {
    /// The line that names what confidential inference serves.
    enum Shield {
        case title, caption
    }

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
    /// The provider whose logo stands where a symbol would.
    var logo: String?
    var shield: Shield?
    /// A second quiet line, for what is said beside the caption rather than in it.
    var detail: String?
    /// A caution under everything else.
    var note: String?
    /// Cuts the title at the end of its line, for a name of any length whose page shows it in full.
    var titleOnOneLine = false

    var body: some View {
        if let logo {
            LeadingRow { RowLogo(provider: logo) } content: { text }
        } else if let symbol {
            LeadingRow { Image(systemName: symbol).foregroundStyle(symbolColor) } content: { text }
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
                Text(caption)
                    .foregroundStyle(captionColor)
                    .confidentialShield(shield == .caption)
                    .font(.footnote)
            }
            if let detail { Text(detail).font(.footnote).foregroundStyle(Theme.textSecondary) }
            if let note { Text(note).font(.footnote).foregroundStyle(Theme.warning) }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    private var name: some View {
        Text(title)
            .foregroundStyle(titleColor)
            .confidentialShield(shield == .title)
            .lineLimit(titleOnOneLine ? 1 : nil)
    }
}

/// A provider's logo at the start of a row, as wide as a symbol there.
@available(iOS 17.0, *)
private struct RowLogo: View {
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 22
    let provider: String

    var body: some View {
        BackendBrandIcon(key: provider, size: size)
            // Beside a first line of text, the middle of the logo stands at the middle of the line's capitals.
            .alignmentGuide(.firstTextBaseline) { $0.height * 0.82 }
            .accessibilityHidden(true)
    }
}

/// A symbol or a logo and the text beside it. The system's label wraps the text back under the symbol at the largest
/// text sizes, so there the two stand in columns of their own.
@available(iOS 17.0, *)
struct LeadingRow<Icon: View, Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    /// One width for every symbol, so the texts of a group stay in line.
    @ScaledMetric(relativeTo: .body) private var symbolWidth: CGFloat = 24
    /// Keeps the symbol beside the first line of a long text, rather than at its middle.
    var symbolOnTop = false
    @ViewBuilder let icon: () -> Icon
    @ViewBuilder let content: () -> Content

    var body: some View {
        if symbolOnTop || typeSize.isAccessibilitySize {
            // As far apart as the system's label puts them, until the text needs the room.
            HStack(alignment: .firstTextBaseline, spacing: typeSize.isAccessibilitySize ? Theme.Spacing.md : Theme.Spacing.lg) {
                icon().frame(width: symbolWidth)
                content()
            }
        } else {
            Label { content() } icon: { icon() }
        }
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
                GroupedChevron()
            }
            .frame(minHeight: 28)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

@available(iOS 17.0, *)
extension GroupedOpenRow where Label == GroupedRow {
    init(title: String, caption: String? = nil, symbol: String? = nil, action: @escaping () -> Void) {
        self.init(open: action) { GroupedRow(title: title, caption: caption, symbol: symbol) }
    }
}

/// The mark at the end of a row that opens a page, or, pointing down or up, of one that opens in place.
@available(iOS 17.0, *)
struct GroupedChevron: View {
    /// Whether the rows under it are shown, for a row that opens in place.
    var isOpen: Bool?

    var body: some View {
        Image(systemName: isOpen.map { $0 ? "chevron.up" : "chevron.down" } ?? "chevron.right")
            .font(.footnote.weight(.semibold))
            // The colour a `NavigationLink` gives its own.
            .foregroundStyle(Color(.tertiaryLabel))
            .accessibilityHidden(true)
    }
}

/// A row that shows or hides the rows under it: details that few people need.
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
                GroupedChevron(isOpen: shown)
            }
            .frame(minHeight: 28)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityValue(shown ? String(localized: "Expanded") : String(localized: "Collapsed"))
        .accessibilityIdentifier(identifier)
        if shown { content() }
    }
}

@available(iOS 17.0, *)
extension GroupedDisclosure where Label == GroupedRow {
    init(
        title: String,
        symbol: String? = nil,
        identifier: String = "",
        isExpanded: Binding<Bool>? = nil,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.init(isExpanded: isExpanded, identifier: identifier, content: content) {
            GroupedRow(title: title, symbol: symbol)
        }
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
            .frame(minHeight: 28)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A choice said in words: its name, what it means, and a caution when there is one.
@available(iOS 17.0, *)
struct GroupedChoiceRow: View {
    let title: String
    var caption: String?
    /// A caution under the caption, when there is one.
    var note: String?
    let selected: Bool
    var shield: GroupedRow.Shield?
    let onSelect: () -> Void

    var body: some View {
        GroupedChoice(selected: selected, choose: onSelect) {
            GroupedRow(title: title, caption: caption, shield: shield, note: note)
        }
    }
}

/// How something the owner just asked for went.
struct ActionOutcome: Equatable {
    let text: String
    var failed = false
}

/// An outcome, on the group it belongs to.
@available(iOS 17.0, *)
struct GroupedOutcome: View {
    let text: String
    var failed = false

    var body: some View {
        LeadingRow { Image(systemName: failed ? "exclamationmark.triangle" : "checkmark.circle") } content: { Text(text) }
            .font(.subheadline)
            .foregroundStyle(failed ? Theme.danger : Theme.success)
            .fixedSize(horizontal: false, vertical: true)
    }
}

@available(iOS 17.0, *)
extension GroupedOutcome {
    init(_ outcome: ActionOutcome) {
        self.init(text: outcome.text, failed: outcome.failed)
    }
}
#endif
