// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The parts every Debug screen is built from.

extension AppStore {
    /// Reads from the paired gateway. The answer of a gateway this phone has
    /// since left is dropped, as is a read asked for while none is paired.
    func debug<T>(_ read: (DebugClient) async throws -> T) async throws -> T {
        guard let admin else { throw CancellationError() }
        let answer = try await read(admin.debug)
        guard self.admin === admin else { throw CancellationError() }
        return answer
    }

    /// Whether the gateway lets this phone take the owner's actions. A preview has no gateway to ask, so it says.
    func offersOwnerActions(_ preview: Bool?) -> Bool {
        preview ?? (statusSnapshot?.capabilities.supportsOwnerActions == true)
    }
}

extension View {
    /// Reads a screen's value when it opens, unless it is there from before the reader went deeper.
    func loadOnce(_ load: some DebugLoadState, _ read: @escaping () async -> Void) -> some View {
        task { if !load.hasValue { await read() } }
    }

    /// Calls `refresh` now and then every `interval` while the screen is in front. Leaving the screen
    /// or the app cancels the wait and any read still running. A change of `key` starts over.
    func pollWhileVisible(
        every interval: Duration,
        key: some Hashable = 0,
        _ refresh: @escaping () async -> Void
    )
        -> some View {
        modifier(PollWhileVisible(interval: interval, key: key, refresh: refresh))
    }
}

private struct PollWhileVisible<Key: Hashable>: ViewModifier {
    private struct Identity: Hashable {
        let active: Bool
        let key: Key
    }

    @Environment(\.scenePhase) private var scenePhase
    let interval: Duration
    let key: Key
    let refresh: () async -> Void

    func body(content: Content) -> some View {
        content.task(id: Identity(active: scenePhase == .active, key: key)) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: interval)
            }
        }
    }
}

/// The frame of a Debug screen: its title, and a column that is pulled down to refresh.
struct DebugScreen<Content: View>: View {
    let title: String
    var refresh: (() async -> Void)?
    @ViewBuilder let content: Content

    var body: some View {
        if let refresh {
            // On its own task, because a pull that ends early would otherwise cancel the read.
            page.refreshable { await Task { await refresh() }.value }
        } else {
            page
        }
    }

    private var page: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.Spacing.md) { content }
                .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// What a load has to show: its value, under a notice when it could not be refreshed, or why there is none.
struct DebugLoaded<Content: View>: View {
    let load: any DebugLoadState
    /// Completes "Couldn't …", as `GatewayErrorView` words it.
    let what: String
    let retry: () async -> Void
    @ViewBuilder let content: Content

    var body: some View {
        if load.hasValue {
            if load.stale { Notice(DebugText.stale, tint: Theme.warning) }
            content
        } else if load.unsupported {
            UnsupportedNotice()
        } else if let error = load.error, !load.loading {
            GatewayErrorView(context: what, error: error) { Task { await retry() } }
                .frame(minHeight: GatewayErrorView.minScrollHeight)
        } else {
            LoadingSkeleton(style: .cards)
        }
    }
}

/// A field that narrows the list under it as the reader types.
struct FilterField: View {
    let label: String
    @Binding var text: String

    var body: some View {
        TextField(label, text: $text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .padding(Theme.Spacing.md)
            .background(Theme.bgSecondary, in: .rect(cornerRadius: Theme.Radius.medium))
    }
}

/// The items of a pager, with the button that reads the next page.
struct DebugPaged<Item: Decodable & Equatable & Sendable & Identifiable, Row: View>: View {
    let pager: DebugPager<Item>
    let what: String
    var empty = DebugText.nothing
    /// Keeps the items that match what the reader filtered on.
    var shown: ([Item]) -> [Item] = { $0 }
    let fetch: (_ cursor: String?) async throws -> DebugListPage<Item>
    @ViewBuilder let row: (Item) -> Row

    var body: some View {
        DebugLoaded(load: pager, what: what, retry: { await pager.reload(fetch) }, content: {
            let items = shown(pager.items)
            if items.isEmpty { EmptyNote(empty) }
            ForEach(items) { row($0) }
            LoadMoreButton(pager: pager, fetch: fetch)
        })
    }
}

struct LoadMoreButton<Item: Decodable & Equatable & Sendable & Identifiable>: View {
    let pager: DebugPager<Item>
    let fetch: (_ cursor: String?) async throws -> DebugListPage<Item>

    var body: some View {
        if pager.nextCursor != nil {
            if pager.moreFailed { Notice(DebugText.stale, tint: Theme.warning) }
            Button(DebugText.loadMore) { Task { await pager.loadMore(fetch) } }
                .buttonStyle(.bordered)
                .frame(maxWidth: .infinity)
                .disabled(pager.loadingMore)
        }
    }
}

struct UnsupportedNotice: View {
    var body: some View {
        DebugCard {
            CardTitle(DebugText.unsupportedTitle)
            Secondary(DebugText.unsupportedBody)
        }
    }
}

/// A line that needs reading: tinted, on a wash of the same colour.
struct Notice: View {
    let text: String
    let tint: Color

    init(_ text: String, tint: Color = Theme.textSecondary) {
        self.text = text
        self.tint = tint
    }

    var body: some View {
        Text(text)
            .scaledFont(size: 13)
            .foregroundStyle(tint)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.md)
            .background(tint.opacity(0.1), in: .rect(cornerRadius: Theme.Radius.medium))
    }
}

/// Why an action of the owner's did not happen.
struct ActionFailure: View {
    let error: Error?

    var body: some View {
        if let error {
            let kind = GatewayErrorView.classify(error)
            Notice(kind.detail(for: "do that"), tint: Theme.danger)
        }
    }
}

struct EmptyNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .scaledFont(size: 14)
            .foregroundStyle(Theme.textSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, Theme.Spacing.lg)
    }
}

/// A titled list on a screen that shows several. The screen's lazy column draws one row per identity,
/// so two lists that name the same things have to be separate children of it.
struct TitledList<Content: View>: View {
    let title: String
    let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            SectionTitle(title)
            content
        }
    }
}

struct SectionTitle: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .scaledFont(size: 14, weight: .semibold)
            .foregroundStyle(Theme.textPrimary)
            .padding(.top, Theme.Spacing.sm)
            .accessibilityAddTraits(.isHeader)
    }
}

struct DebugCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        OmnesisCard(padding: Theme.Spacing.lg) {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(.rect)
    }
}

/// A card's first line: what it is about, and a short state at the end.
struct CardTitle<Trailing: View>: View {
    let text: String
    let chevron: Bool
    let trailing: Trailing

    init(_ text: String, chevron: Bool = false, @ViewBuilder trailing: () -> Trailing) {
        self.text = text
        self.chevron = chevron
        self.trailing = trailing()
    }

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            Text(text)
                .scaledFont(size: 16, weight: .medium)
                .foregroundStyle(Theme.textPrimary)
                .lineLimit(3)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            trailing
            if chevron { Chevron() }
        }
    }
}

extension CardTitle where Trailing == EmptyView {
    init(_ text: String, chevron: Bool = false) {
        self.init(text, chevron: chevron) { EmptyView() }
    }
}

struct Chevron: View {
    var symbol = "chevron.forward"

    var body: some View {
        Image(systemName: symbol)
            .scaledFont(size: 12, weight: .semibold)
            .foregroundStyle(Theme.textMuted)
            .accessibilityHidden(true)
    }
}

struct Secondary: View {
    let text: String
    let tint: Color

    init(_ text: String, tint: Color = Theme.textSecondary) {
        self.text = text
        self.tint = tint
    }

    var body: some View {
        Text(text)
            .scaledFont(size: 13)
            .foregroundStyle(tint)
            .multilineTextAlignment(.leading)
    }
}

struct BodyText: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .scaledFont(size: 15)
            .foregroundStyle(Theme.textPrimary)
            .multilineTextAlignment(.leading)
    }
}

/// A label and its value on one line; a long value wraps beside its label.
struct Fact: View {
    let label: String
    let value: String
    var tint = Theme.textPrimary

    init(_ label: String, _ value: String, tint: Color = Theme.textPrimary) {
        self.label = label
        self.value = value
        self.tint = tint
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.lg) {
            Text(label)
                .foregroundStyle(Theme.textSecondary)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(value)
                .foregroundStyle(tint)
                .multilineTextAlignment(.trailing)
                .layoutPriority(1)
        }
        .scaledFont(size: 13)
        .accessibilityElement(children: .combine)
    }
}

/// Figures side by side, each over its label.
struct Figures: View {
    struct Figure {
        let label: String
        let value: String
        var alarming = false

        init(_ label: String, _ value: String, alarming: Bool = false) {
            self.label = label
            self.value = value
            self.alarming = alarming
        }
    }

    let figures: [Figure]

    init(_ figures: Figure...) {
        self.figures = figures
    }

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.sm) {
            ForEach(figures, id: \.label) { figure in
                VStack(alignment: .leading, spacing: 2) {
                    Text(figure.value)
                        .scaledFont(size: 17, weight: .semibold)
                        .foregroundStyle(figure.alarming ? Theme.danger : Theme.textPrimary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                    Text(figure.label)
                        .scaledFont(size: 12)
                        .foregroundStyle(Theme.textSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

enum Tone {
    case good, bad, warn, active, neutral

    var colors: Theme.PillColor {
        switch self {
        case .good: Self.wash(Theme.success)
        case .bad: Self.wash(Theme.danger)
        case .warn: Self.wash(Theme.warning)
        case .active: Self.wash(Theme.accent)
        case .neutral: .neutralPill
        }
    }

    private static func wash(_ color: Color) -> Theme.PillColor {
        Theme.PillColor(background: color.opacity(0.15), foreground: color)
    }
}

struct TonePill: View {
    let text: String
    let tone: Tone

    init(_ text: String, _ tone: Tone) {
        self.text = text
        self.tone = tone
    }

    var body: some View {
        OmnesisPill(text: text, colors: tone.colors)
    }
}

/// One choice out of several, on a line that scrolls sideways when they do not fit.
struct Choices<Value: Hashable>: View {
    let options: [(value: Value, label: String)]
    @Binding var selection: Value

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Theme.Spacing.sm) {
                ForEach(options, id: \.value) { option in
                    let selected = option.value == selection
                    Button { selection = option.value } label: {
                        Text(option.label)
                            .scaledFont(size: 14, weight: selected ? .semibold : .regular)
                            .foregroundStyle(selected ? Theme.accent : Theme.textSecondary)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 34)
                            .background(selected ? Theme.accent.opacity(0.15) : Theme.bgSecondary, in: Capsule())
                            .overlay { if !selected { Capsule().stroke(Theme.border, lineWidth: 1) } }
                            .padding(.vertical, 5)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }
}

/// A row that opens to show more.
struct Disclosure<Content: View>: View {
    let title: String
    @State private var open: Bool
    private let content: () -> Content

    init(_ title: String, open: Bool = false, @ViewBuilder content: @escaping () -> Content) {
        self.title = title
        _open = State(initialValue: open)
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Button { open.toggle() } label: {
                HStack {
                    Text(title)
                        .scaledFont(size: 14)
                        .foregroundStyle(Theme.accent)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Chevron(symbol: open ? "chevron.up" : "chevron.down")
                }
                .frame(minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(open ? .isSelected : [])
            if open { content() }
        }
    }
}

/// Text shown exactly as it is: a query, JSON, a prompt. It wraps and can be selected.
struct CodeBlock: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .scaledFont(size: 12, design: .monospaced)
            .foregroundStyle(Theme.textPrimary)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.md)
            .background(Theme.bgTertiary, in: .rect(cornerRadius: Theme.Radius.medium))
    }
}

/// Bars for a short series, scaled to its largest value.
struct Bars: View {
    let values: [Double]
    let label: String

    init(_ values: [Double], label: String) {
        self.values = values
        self.label = label
    }

    var body: some View {
        let top = max(values.max() ?? 0, .leastNonzeroMagnitude)
        Canvas { context, size in
            guard !values.isEmpty else { return }
            let slot = size.width / CGFloat(values.count)
            let width = max(slot - min(slot * 0.2, 4), 1)
            for (index, value) in values.enumerated() {
                let height = max(size.height * CGFloat(value / top), 1)
                let bar = CGRect(x: CGFloat(index) * slot, y: size.height - height, width: width, height: height)
                context.fill(Path(bar), with: .color(value > 0 ? Theme.accent : Theme.border))
            }
        }
        .frame(maxWidth: .infinity, minHeight: 40, maxHeight: 40)
        .accessibilityElement()
        .accessibilityLabel(label)
    }
}

/// A label that opens another Debug screen, or a document, a person or a task.
struct DebugLink<Label: View>: View {
    let route: DebugRoute
    @ViewBuilder let label: Label

    var body: some View {
        NavigationLink { DebugDestination(route: route) } label: { label }
            .buttonStyle(.plain)
    }
}

/// A row of a card that opens another screen.
struct LinkRow: View {
    let title: String
    let route: DebugRoute

    var body: some View {
        DebugLink(route: route) {
            HStack {
                BodyText(title).frame(maxWidth: .infinity, alignment: .leading)
                Chevron()
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
    }
}

/// A sheet over a Debug screen, with its own way back out and room to go deeper.
struct DebugSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        NavigationStack {
            DebugScreen(title: title) { content }
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
    }
}
#endif
