// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

// The shared building blocks every page uses. `desktop/src/Omnesis.Desktop.MacOS/DESIGN.md` describes when to use each.

// MARK: - Page

/// A page in the content area: a title, an optional one-line subtitle, one trailing action, then content.
struct DesktopPage<Accessory: View, Content: View>: View {
    let title: String
    var subtitle: String?
    /// An identity icon beside the title, for a page about one thing (a source, a device).
    var icon: AnyView?
    var width: CGFloat = DesktopDesignTokens.Layout.generalWidth
    var scrolls = true
    @ViewBuilder var accessory: () -> Accessory
    @ViewBuilder var content: () -> Content

    var body: some View {
        let stack = VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopPageHeader(title: title, subtitle: subtitle, icon: icon, accessory: accessory)
            content()
        }
        .frame(maxWidth: width, alignment: .leading)
        .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
        .padding(.top, DesktopDesignTokens.Space.section)
        .padding(.bottom, DesktopDesignTokens.Layout.wideMargin)
        .frame(maxWidth: .infinity, alignment: .top)
        Group {
            if scrolls { ScrollView { stack } } else { stack.frame(maxHeight: .infinity, alignment: .top) }
        }
        .background(DesktopTheme.canvas)
        .navigationTitle(title)
    }
}

extension DesktopPage where Accessory == EmptyView {
    init(
        title: String,
        subtitle: String? = nil,
        icon: AnyView? = nil,
        width: CGFloat = DesktopDesignTokens.Layout.generalWidth,
        scrolls: Bool = true,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.init(
            title: title,
            subtitle: subtitle,
            icon: icon,
            width: width,
            scrolls: scrolls,
            accessory: { EmptyView() },
            content: content
        )
    }
}

struct DesktopPageHeader<Accessory: View>: View {
    let title: String
    var subtitle: String?
    var icon: AnyView?
    @ViewBuilder var accessory: () -> Accessory

    var body: some View {
        HStack(alignment: .center, spacing: DesktopDesignTokens.Space.regular) {
            if let icon { icon }
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                Text(title).font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
                if let subtitle {
                    Text(subtitle).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.regular)
            accessory()
        }
    }
}

/// A titled group of content inside a page. The title is optional; the content is never collapsible.
struct DesktopSection<Content: View>: View {
    var title: String?
    var footnote: String?
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if let title {
                Text(title).font(DesktopDesignTokens.Typography.section).accessibilityAddTraits(.isHeader)
            }
            content()
            if let footnote {
                Text(footnote).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Status

enum DesktopStatusKind: Equatable {
    case ready, working, attention, failed, paused, off

    var symbol: String {
        switch self {
        case .ready: "checkmark.circle.fill"
        case .working: "arrow.triangle.2.circlepath"
        case .attention: "exclamationmark.circle.fill"
        case .failed: "xmark.octagon.fill"
        case .paused: "pause.circle.fill"
        case .off: "minus.circle"
        }
    }

    var color: Color {
        switch self {
        case .ready: DesktopTheme.success
        case .working: DesktopTheme.accent
        case .attention: DesktopTheme.warning
        case .failed: DesktopTheme.danger
        case .paused, .off: DesktopTheme.tertiary
        }
    }

    /// The colour of its words on `tint`.
    var words: Color {
        switch self {
        case .ready: DesktopTheme.Words.success
        case .working: DesktopTheme.Words.accent
        case .attention: DesktopTheme.Words.warning
        case .failed: DesktopTheme.Words.danger
        case .paused, .off: DesktopTheme.secondary
        }
    }

    var tint: Color {
        switch self {
        case .ready: DesktopTheme.success.opacity(0.12)
        case .working: DesktopTheme.accent.opacity(0.12)
        case .attention: DesktopTheme.warning.opacity(0.14)
        case .failed: DesktopTheme.dangerSurface
        case .paused, .off: DesktopTheme.selected
        }
    }
}

/// Icon and colour together, never colour alone.
struct DesktopStatusBadge: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let kind: DesktopStatusKind
    let label: String
    var compact = false

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: kind.symbol).font(.system(size: compact ? 11 : 12, weight: .semibold))
                .symbolEffect(.pulse, isActive: !reduceMotion && kind == .working)
                .foregroundStyle(kind.color)
            Text(label)
                .font(compact ? DesktopDesignTokens.Typography.caption.weight(.medium) : DesktopDesignTokens.Typography.metadata
                    .weight(.medium))
                .lineLimit(1)
        }
        .foregroundStyle(kind.words)
        .padding(.horizontal, compact ? 6 : 8).padding(.vertical, compact ? 2 : 4)
        .background(kind.tint, in: Capsule())
        .accessibilityElement(children: .combine)
    }
}

/// A problem or state that needs the person: icon, plain title, at most one sentence, one action. Work whose extent is
/// known has a bar under its words.
struct DesktopStatusCard<Actions: View>: View {
    let kind: DesktopStatusKind
    let title: String
    var message: String?
    var icon: AnyView?
    var progress: DesktopStatusProgress?
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        HStack(alignment: .center, spacing: DesktopDesignTokens.Space.regular) {
            Group {
                if let icon { icon } else {
                    Image(systemName: kind.symbol).font(.system(size: 22, weight: .semibold)).foregroundStyle(kind.color)
                }
            }.frame(width: 40, height: 40).background(kind.tint, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                if let message {
                    Text(message).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let progress {
                    ProgressView(value: progress.fraction)
                        .tint(kind == .attention ? DesktopTheme.warning : DesktopTheme.accent)
                        .accessibilityLabel(title)
                        .accessibilityValue(progress.text ?? "")
                }
            }
            .frame(maxWidth: progress == nil ? nil : .infinity, alignment: .leading)
            if progress == nil {
                Spacer(minLength: DesktopDesignTokens.Space.regular)
                HStack(spacing: DesktopDesignTokens.Space.small) { actions() }
            } else {
                // In no stack of their own: an empty one would still take a gap, and the bar would stop short of the card's margin.
                actions()
            }
        }
        .padding(DesktopDesignTokens.Space.regular)
        .background(
            kind == .attention ? DesktopTheme.warningSurface : DesktopTheme.elevated,
            in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
        )
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(
            kind == .ready || kind == .off || kind == .paused ? DesktopTheme.border : kind.color.opacity(0.45)
        ))
        .accessibilityElement(children: .contain)
    }
}

/// How far some work has got.
struct DesktopStatusProgress: Equatable {
    /// From 0 to 1.
    let fraction: Double
    /// The same in words, such as "310 of 1,240", where the card's title does not say it.
    var text: String?
}

extension DesktopStatusCard where Actions == EmptyView {
    init(kind: DesktopStatusKind, title: String, message: String? = nil, icon: AnyView? = nil, progress: DesktopStatusProgress? = nil) {
        self.init(kind: kind, title: title, message: message, icon: icon, progress: progress, actions: { EmptyView() })
    }
}

// MARK: - Identity icons

/// The art a source or provider declares: a data URI or URL, a colour pair, or an SF Symbol fallback.
struct DesktopIdentityArt: Equatable {
    var image: String?
    var color: String?
    var background: String?
    var symbol: String = "square.stack.3d.up"
    /// A monochrome image drawn in the page's ink colour, like the provider logos.
    var template = false
    /// An app's own icon, already shaped as a badge: ``DesktopIconBadge`` draws it at the full badge size.
    var isAppIcon = false
}

/// Decodes descriptor art once per string; descriptors repeat across rows.
@MainActor
enum DesktopIdentityImageCache {
    private static var images: [String: NSImage] = [:]

    static func image(for source: String) -> NSImage? {
        if let cached = images[source] { return cached }
        guard source.hasPrefix("data:"), let comma = source.firstIndex(of: ","),
              source[source.startIndex ..< comma].contains(";base64"),
              let data = Data(base64Encoded: String(source[source.index(after: comma)...])),
              let image = NSImage(data: data) else { return nil }
        if images.count > 256 { images.removeAll() }
        images[source] = image
        return image
    }
}

struct DesktopIdentityIcon: View {
    let art: DesktopIdentityArt
    var size: CGFloat = 20

    var body: some View {
        Group {
            if let source = art.image, let image = DesktopIdentityImageCache.image(for: source) {
                if art.template {
                    Image(nsImage: image).renderingMode(.template).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                        .foregroundStyle(DesktopTheme.ink)
                } else {
                    Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                }
            } else if let source = art.image, source.hasPrefix("https:"), let url = URL(string: source) {
                HostedImage(url: url) { image in
                    if let image { image.resizable().aspectRatio(contentMode: .fit) } else { fallback }
                }
            } else {
                fallback
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var fallback: some View {
        Image(systemName: art.symbol)
            .font(.system(size: size * 0.55, weight: .semibold))
            .foregroundStyle(art.color.flatMap(Color.init(desktopHex:)) ?? DesktopTheme.accent)
            .frame(width: size, height: size)
            .background(art.badgeSurface, in: RoundedRectangle(cornerRadius: size * 0.24))
    }
}

extension Color {
    /// `#RRGGBB` or `RRGGBB`; nil for anything else.
    init?(desktopHex value: String) {
        var hex = value.trimmingCharacters(in: .whitespaces)
        if hex.hasPrefix("#") { hex.removeFirst() }
        guard hex.count == 6, let number = UInt32(hex, radix: 16) else { return nil }
        self.init(
            .sRGB,
            red: Double((number >> 16) & 255) / 255,
            green: Double((number >> 8) & 255) / 255,
            blue: Double(number & 255) / 255
        )
    }
}

// MARK: - Choice grid

private struct UniformTileTextKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    fileprivate var uniformTileText: Bool {
        get { self[UniformTileTextKey.self] }
        set { self[UniformTileTextKey.self] = newValue }
    }
}

/// One tile in a grid people choose from: icon, name, optional detail, and a check when already set up.
struct DesktopIconTile: View {
    @Environment(\.uniformTileText) private var uniformText
    let title: String
    var detail: String?
    let art: DesktopIdentityArt
    var selected = false
    var badge: String?
    /// Draws the icon as a ``DesktopIconBadge``, so tiles offered side by side share one treatment.
    var badgedIcon = false
    var logoStrip: [DesktopIdentityArt] = []
    var symbolTint: Color?
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                HStack(alignment: .top) {
                    if !logoStrip.isEmpty {
                        HStack(spacing: 6) {
                            ForEach(logoStrip.indices, id: \.self) { index in
                                DesktopIdentityIcon(art: logoStrip[index], size: 16)
                            }
                        }
                        .frame(height: 32)
                    } else if let symbolTint {
                        Image(systemName: art.symbol)
                            .font(.system(size: 21, weight: .medium))
                            .foregroundStyle(symbolTint)
                            .frame(width: 32, height: 32)
                            .accessibilityHidden(true)
                    } else if badgedIcon {
                        DesktopIconBadge(art: art, size: 32)
                    } else {
                        DesktopIdentityIcon(art: art, size: 32)
                    }
                    Spacer()
                    if selected {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(DesktopTheme.success)
                            .font(.system(size: 16, weight: .semibold)).accessibilityLabel("Already added")
                    }
                }
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(2, reservesSpace: uniformText)
                    .multilineTextAlignment(.leading)
                if let detail {
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .lineLimit(2, reservesSpace: uniformText).multilineTextAlignment(.leading)
                }
                if let badge {
                    Text(badge).font(DesktopDesignTokens.Typography.caption.weight(.semibold)).foregroundStyle(DesktopTheme.secondary)
                        .padding(.horizontal, 6).padding(.vertical, 2).background(DesktopTheme.selected, in: Capsule())
                }
            }
            .frame(maxWidth: .infinity, minHeight: 96, alignment: .topLeading)
            .padding(DesktopDesignTokens.Space.medium)
            .background(
                hovered ? DesktopTheme.hover : DesktopTheme.surface,
                in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
            )
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
                .strokeBorder(selected ? DesktopTheme.success.opacity(0.5) : DesktopTheme.border))
            .contentShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel(title)
    }
}

enum DesktopTileLayout {
    /// Keep the four everyday choices in complete rows, including beside a wide sidebar.
    nonisolated static func columns(for width: CGFloat, minimum: CGFloat = 180) -> Int {
        let spacing = DesktopDesignTokens.Space.medium
        if width >= 4 * minimum + 3 * spacing { return 4 }
        return width >= 2 * minimum + spacing ? 2 : 1
    }
}

struct DesktopTileGrid<Content: View>: View {
    var minimum: CGFloat = 168
    /// Reserve both text lines for each field so wrapped titles and short statuses align.
    var uniformText = false
    /// A chooser with a small, known set can balance its rows explicitly.
    var columnCount: Int?
    @ViewBuilder var content: () -> Content

    var body: some View {
        let spacing = DesktopDesignTokens.Space.medium
        let columns = columnCount.map { Array(repeating: GridItem(.flexible(), spacing: spacing), count: $0) }
            ?? [GridItem(.adaptive(minimum: minimum), spacing: spacing)]
        LazyVGrid(columns: columns, alignment: .leading, spacing: spacing, content: content)
            .environment(\.uniformTileText, uniformText)
    }
}

// MARK: - Rows

/// A row in a monitored collection: icon, name, one quiet detail line, a status badge, trailing actions.
struct DesktopListRow<Trailing: View>: View {
    let title: String
    var detail: String?
    /// A second line, for a row whose detail is a sentence of its own.
    var moreDetail: String?
    var art: DesktopIdentityArt?
    /// The document the row is, whose picture stands in for `art` when there is one.
    var documentId: String?
    var status: (DesktopStatusKind, String)?
    var action: (() -> Void)?
    @ViewBuilder var trailing: () -> Trailing
    @State private var hovered = false

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if let art {
                DesktopDocumentIcon(documentId: documentId, size: 24, pictureSize: 38) { DesktopIdentityIcon(art: art, size: 24) }
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                ForEach([detail, moreDetail].compactMap(\.self), id: \.self) { line in
                    Text(line).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if let status { DesktopStatusBadge(kind: status.0, label: status.1, compact: true) }
            trailing()
            if action != nil {
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .background(
            hovered && action != nil ? DesktopTheme.hover : Color.clear,
            in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium)
        )
        .contentShape(Rectangle())
        .onTapGesture { action?() }
        .onHover { hovered = $0 }
        // Trailing controls stay separate elements so each can be reached and pressed on its own.
        .accessibilityElement(children: Trailing.self == EmptyView.self ? .combine : .contain)
        .accessibilityLabel(title)
        .accessibilityValue([detail, moreDetail, status?.1].compactMap { $0 }.joined(separator: " · "))
        .accessibilityAddTraits(action == nil ? [] : .isButton)
        .accessibilityAction { action?() }
    }
}

extension DesktopListRow where Trailing == EmptyView {
    init(
        title: String,
        detail: String? = nil,
        art: DesktopIdentityArt? = nil,
        documentId: String? = nil,
        status: (DesktopStatusKind, String)? = nil,
        action: (() -> Void)? = nil
    ) {
        self.init(title: title, detail: detail, moreDetail: nil, art: art, documentId: documentId, status: status, action: action, trailing: { EmptyView() })
    }
}

/// Rows grouped on one surface. Put `DesktopRowSeparator()` between rows, or use the item form,
/// which separates them itself.
struct DesktopRowGroup<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(spacing: 0) { content() }
            .padding(DesktopDesignTokens.Space.xSmall)
            .background(DesktopTheme.grouped, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
            .accessibilityElement(children: .contain)
    }
}

/// A `DesktopRowGroup` built from items, with a separator between consecutive rows.
struct DesktopRowList<Data: RandomAccessCollection, Row: View>: View where Data.Element: Identifiable {
    let items: Data
    @ViewBuilder var row: (Data.Element) -> Row

    var body: some View {
        let last = items.last?.id
        DesktopRowGroup {
            ForEach(items) { item in
                row(item)
                if item.id != last { DesktopRowSeparator() }
            }
        }
    }
}

struct DesktopRowSeparator: View {
    var body: some View {
        Rectangle().fill(DesktopTheme.separator).frame(height: 1).padding(.horizontal, DesktopDesignTokens.Space.medium)
    }
}

// MARK: - Empty and loading

struct DesktopEmptyState<Actions: View>: View {
    let symbol: String
    let title: String
    var message: String?
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        VStack(spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: symbol).font(.system(size: 34, weight: .regular)).foregroundStyle(DesktopTheme.accent)
                .frame(width: 64, height: 64).background(DesktopTheme.accent.opacity(0.1), in: Circle())
                .accessibilityHidden(true)
            Text(title).font(DesktopDesignTokens.Typography.section).multilineTextAlignment(.center)
            if let message {
                Text(message).font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                    .multilineTextAlignment(.center).frame(maxWidth: 420).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: DesktopDesignTokens.Space.small) { actions() }.padding(.top, DesktopDesignTokens.Space.xSmall)
        }
        .frame(maxWidth: .infinity).padding(.vertical, DesktopDesignTokens.Layout.wideMargin)
    }
}

extension DesktopEmptyState where Actions == EmptyView {
    init(symbol: String, title: String, message: String? = nil) {
        self.init(symbol: symbol, title: title, message: message, actions: { EmptyView() })
    }
}

// MARK: - In-window pages

extension View {
    /// Pushes a page onto the content area's navigation stack. The app has one window; detail and
    /// task pages open inside it, never as a sheet or a second window.
    func desktopPage(
        isPresented: Binding<Bool>,
        key: AnyHashable? = nil,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping () -> some View
    )
        -> some View {
        modifier(DesktopPagePresenter(isPresented: isPresented, key: key, destination: content))
            .onChange(of: isPresented.wrappedValue) { wasShown, isShown in
                if wasShown, !isShown { onDismiss?() }
            }
    }

    /// A button that names no style looks like the app's others. Set on a page, never around its navigation
    /// stack or split view: the system's own Back and sidebar buttons would take the look too.
    func desktopPageButtons() -> some View {
        buttonStyle(DesktopButtonStyle())
    }

    /// The look and Back keys every pushed page shares: Escape and Command-[ go back, beside the
    /// window's own back button. Only the page in front takes the keys; the stack keeps the pages
    /// under it alive, and their keys would otherwise answer first.
    func desktopPushedPage(inFront: Bool = true, back: @escaping () -> Void) -> some View {
        omnesisTheme().desktopPageButtons()
            .onExitCommand(perform: inFront ? back : nil)
            .background {
                Button("Back", action: back).keyboardShortcut("[", modifiers: .command).disabled(!inFront)
                    .opacity(0).frame(width: 0, height: 0).allowsHitTesting(false).accessibilityHidden(true)
            }
    }

    /// `key` names the page when what it shows is kept outside this view. A view that is made again then
    /// finds the page it already opened, instead of opening it a second time on top.
    func desktopPage<Item: Identifiable>(
        item: Binding<Item?>,
        key: AnyHashable? = nil,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping (Item) -> some View
    )
        -> some View {
        // A key path keeps the derived binding equal to itself from one update to the next, so the
        // stack does not see a new destination each time the presenting page is drawn again.
        desktopPage(isPresented: item.desktopPagePresented, key: key, onDismiss: onDismiss) {
            DesktopItemPage(item: item, destination: content)
        }
    }
}

/// Keep a single destination registration in the library stack. Onboarding and isolated
/// windows have their own plain NavigationStack and can use the system presentation there.
private struct DesktopPagePresenter<Page: View>: ViewModifier {
    @Environment(\.desktopLibraryNavigator) private var navigator
    @Binding var isPresented: Bool
    let key: AnyHashable?
    let destination: () -> Page
    @State private var own = UUID()
    @State private var requested = false
    @State private var appeared = false

    func body(content: Content) -> some View {
        if let navigator {
            content.onChange(of: isPresented, initial: true) {
                let appearing = !appeared
                appeared = true
                // Back can reveal the parent one frame before its binding is cleared.
                guard requested != isPresented else { return }
                requested = isPresented
                guard appearing, !navigator.path.isEmpty, !navigator.isPresented(id: id) else { return present(in: navigator) }
                // This page was itself opened in this frame, with its own page already asked for. The stack
                // takes one change of its path per frame, and would drop the second one.
                let path = navigator.path
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(50))
                    if navigator.path == path { present(in: navigator) } else { isPresented = false }
                }
            }
        } else {
            content.navigationDestination(isPresented: $isPresented) {
                destination().desktopPushedPage { isPresented = false }
            }
        }
    }

    private var id: AnyHashable {
        key ?? AnyHashable(own)
    }

    private func present(in navigator: DesktopLibraryNavigator) {
        navigator.present(id: id, binding: $isPresented) {
            AnyView(DesktopBoundDestination(id: id, isPresented: $isPresented, page: destination()))
        }
    }
}

/// A task may clear its binding from inside the destination while the presenting
/// view is offscreen and its change handlers are suspended.
private struct DesktopBoundDestination<Page: View>: View {
    let id: AnyHashable
    @Binding var isPresented: Bool
    let page: Page
    @Environment(\.desktopLibraryNavigator) private var navigator

    var body: some View {
        page.onChange(of: isPresented) { _, shown in
            if !shown { navigator?.closePresented(id: id) }
        }
    }
}

/// Item-based presentations can replace an item without passing through nil, for example
/// when another interaction arrives. Resolve the current item inside the pushed page.
private struct DesktopItemPage<Item: Identifiable, Page: View>: View {
    @Binding var item: Item?
    let destination: (Item) -> Page

    var body: some View {
        if let item { destination(item).id(item.id) }
    }
}

extension Optional {
    /// Whether a page is shown for this item; setting it to false closes the page.
    fileprivate var desktopPagePresented: Bool {
        get { self != nil }
        set { if !newValue { self = nil } }
    }
}
