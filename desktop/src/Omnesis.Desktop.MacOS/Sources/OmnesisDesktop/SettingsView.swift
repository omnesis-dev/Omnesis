// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import os
import SwiftUI

/// The Settings places. Each tab's id, title and symbol are defined once here, so two tabs can never
/// share a label or an icon.
enum DesktopSettingsTab: String, CaseIterable, Identifiable {
    case general, ai, backups, storage, updates, memory, privacy

    var id: String {
        rawValue
    }

    var title: String {
        switch self {
        case .general: "General"
        case .ai: "AI"
        case .backups: "Backups"
        case .storage: "Storage"
        case .updates: "Updates"
        case .memory: "Performance"
        case .privacy: "Privacy"
        }
    }

    var symbol: String {
        switch self {
        case .general: "gearshape"
        case .ai: "sparkles"
        case .backups: "clock.arrow.circlepath"
        case .storage: "internaldrive"
        case .updates: "arrow.down.circle"
        case .memory: "gauge.with.dots.needle.33percent"
        case .privacy: "hand.raised"
        }
    }

    /// The tab for a stored id; an unknown id opens General.
    init(storedId: String) {
        self = Self(rawValue: storedId) ?? .general
    }
}

/// Settings as a page in the main window: a title, a tab bar, then the selected tab.
struct DesktopSettingsView: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        let tab = DesktopSettingsTab(storedId: store.settingsTab)
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Text("Settings").font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
                    if let label = store.state.remoteLibraryLabel {
                        Label(label, systemImage: "network").font(DesktopDesignTokens.Typography.secondary)
                            .foregroundStyle(DesktopTheme.secondary).lineLimit(1).help(label)
                    }
                }
                DesktopSettingsTabBar(tabs: DesktopSettingsTab.allCases, selection: tab) {
                    store.settingsTab = $0.rawValue
                }
            }
            .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
            .padding(.top, DesktopDesignTokens.Space.section)
            .padding(.bottom, DesktopDesignTokens.Space.medium)
            .frame(maxWidth: .infinity)
            Rectangle().fill(DesktopTheme.separator).frame(height: 1)
            content(tab).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(DesktopTheme.canvas)
        .navigationTitle("Settings")
        .omnesisTheme()
    }

    @ViewBuilder
    private func content(_ tab: DesktopSettingsTab) -> some View {
        switch tab {
        case .ai, .storage, .memory, .privacy:
            if store.apiContext == nil, !store.state.canOpenLibrary {
                DesktopSettingsPane { DesktopClosedLibraryCard() }
            } else { libraryContent(tab) }
        default: libraryContent(tab)
        }
    }

    @ViewBuilder
    private func libraryContent(_ tab: DesktopSettingsTab) -> some View {
        switch tab {
        case .general: DesktopGeneralSettingsView()
        case .ai: DesktopModelsView(context: store.apiContext).id("ai-\(store.apiContextEpoch)")
        case .backups: DesktopBackupsView(context: store.apiContext).id("backups-\(store.apiContextEpoch)")
        case .storage: DesktopStorageView(context: store.apiContext).id("storage-\(store.apiContextEpoch)")
        case .updates: DesktopUpdatesView()
        case .memory: DesktopMemoryView(context: store.apiContext).id("memory-\(store.apiContextEpoch)")
        case .privacy: DesktopPrivacySettingsView(context: store.apiContext).id("privacy-\(store.apiContextEpoch)")
        }
    }
}

/// A row of icon-over-label tabs, like the toolbar of a Mac settings window: each tab is as wide as
/// its own icon and label plus the same padding, with one constant gap between tabs.
struct DesktopSettingsTabBar: View {
    static let gap: CGFloat = 4
    let tabs: [DesktopSettingsTab]
    let selection: DesktopSettingsTab
    let select: (DesktopSettingsTab) -> Void

    var body: some View {
        HStack(spacing: Self.gap) {
            ForEach(tabs) { tab in
                DesktopSettingsTabButton(tab: tab, selected: tab == selection) { select(tab) }
            }
        }
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Settings sections")
    }
}

private struct DesktopSettingsTabButton: View {
    let tab: DesktopSettingsTab
    let selected: Bool
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Image(systemName: tab.symbol).font(.system(size: 17, weight: selected ? .semibold : .regular))
                    .frame(height: 20)
                Text(tab.title).font(DesktopDesignTokens.Typography.caption.weight(.medium)).lineLimit(1)
            }
            .foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.secondary)
            .fixedSize()
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(
                selected ? DesktopTheme.selected : hovered ? DesktopTheme.hover : Color.clear,
                in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium)
            )
            .contentShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel(tab.title)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
        .accessibilityIdentifier("settings-tab-" + tab.rawValue)
    }
}

// MARK: - Shared page parts for Settings

/// One Settings tab's scrolling content in the reading width.
struct DesktopSettingsPane<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) { content() }
                .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
                .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
                .padding(.vertical, DesktopDesignTokens.Space.section)
                .frame(maxWidth: .infinity)
        }
        .background(DesktopTheme.canvas)
    }
}

/// A page pushed from Settings: an optional icon, a title, one line of explanation, then content.
struct DesktopSettingsSubpage<Content: View>: View {
    let title: String
    var subtitle: String?
    var icon: AnyView?
    @ViewBuilder var content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
                DesktopPageHeader(title: title, subtitle: subtitle, icon: icon) { EmptyView() }
                content()
            }
            .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
            .padding(.vertical, DesktopDesignTokens.Space.section)
            .frame(maxWidth: .infinity)
        }
        .background(DesktopTheme.canvas)
        .navigationTitle(title)
    }
}

/// A Settings row: icon or service mark, name, one detail line, a quiet value, a status badge, and
/// either a trailing control or a chevron that opens a page. Controls inside stay separate for
/// VoiceOver and keyboard focus.
struct DesktopSettingsRow<Trailing: View>: View {
    let title: String
    var detail: String?
    var symbol: String?
    /// A service's own mark, shown in place of the symbol.
    var mark: DesktopProviderMark?
    var value: String?
    var status: (DesktopStatusKind, String)?
    /// Names the button of a row that opens a page, for tests and assistive tools.
    var identifier: String?
    var open: (() -> Void)?
    @ViewBuilder var trailing: () -> Trailing
    @State private var hovered = false

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if let open {
                if let identifier {
                    opener(open).accessibilityIdentifier(identifier)
                } else {
                    opener(open)
                }
            } else {
                summary(chevron: false).accessibilityElement(children: .combine)
            }
            trailing()
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .background(hovered && open != nil ? DesktopTheme.hover : Color.clear, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .onHover { hovered = $0 }
        .accessibilityElement(children: .contain)
    }

    /// The button is named by the place it opens; its value, status and detail are read after the name.
    private func opener(_ open: @escaping () -> Void) -> some View {
        Button(action: open) { summary(chevron: true) }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityLabel(Text(title))
            .accessibilityValue(Text([value, status?.1, detail].compactMap { $0 }.joined(separator: ", ")))
            .accessibilityAddTraits(.isButton)
    }

    private func summary(chevron: Bool) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            if let mark {
                mark.accessibilityHidden(true)
            } else if let symbol {
                Image(systemName: symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(DesktopTheme.accent)
                    .frame(width: 28, height: 28)
                    .background(DesktopTheme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control))
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium)).lineLimit(1)
                if let detail {
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if let value {
                Text(value).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .lineLimit(1).truncationMode(.middle)
            }
            if let status { DesktopStatusBadge(kind: status.0, label: status.1, compact: true) }
            if chevron {
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(DesktopTheme.decorative)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }
}

extension DesktopSettingsRow where Trailing == EmptyView {
    init(
        title: String,
        detail: String? = nil,
        symbol: String? = nil,
        mark: DesktopProviderMark? = nil,
        value: String? = nil,
        status: (DesktopStatusKind, String)? = nil,
        identifier: String? = nil,
        open: (() -> Void)? = nil
    ) {
        self.init(
            title: title, detail: detail, symbol: symbol, mark: mark, value: value, status: status,
            identifier: identifier, open: open, trailing: { EmptyView() }
        )
    }
}

/// A short status line under a control: what went wrong, or what happened, in one sentence.
struct DesktopInlineNotice: View {
    enum Tone { case error, success, info }
    let tone: Tone
    let text: String

    var body: some View {
        Label {
            Text(text).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: tone == .error ? "exclamationmark.circle.fill" : tone == .success ? "checkmark.circle.fill" : "info.circle")
        }
        .font(DesktopDesignTokens.Typography.secondary)
        .foregroundStyle(tone == .error ? DesktopTheme.danger : tone == .success ? DesktopTheme.success : DesktopTheme.secondary)
        .accessibilityElement(children: .combine)
    }
}

/// A labelled text field drawn as a visible field: label above, a bordered box, focus ring.
struct DesktopLabeledField: View {
    let label: String
    @Binding var text: String
    var secure = false
    var placeholder = ""
    var invalid = false
    var identifier: String?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
            Group {
                if secure {
                    SecureField(label, text: $text, prompt: Text(placeholder)).privacySensitive()
                } else {
                    TextField(label, text: $text, prompt: Text(placeholder))
                }
            }
            .textFieldStyle(.plain)
            .labelsHidden()
            .focused($focused)
            .font(DesktopDesignTokens.Typography.body)
            .padding(.horizontal, 10).frame(height: 32)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control).strokeBorder(
                invalid ? DesktopTheme.danger : focused ? DesktopTheme.focusRing : DesktopTheme.strongBorder.opacity(0.55),
                lineWidth: focused || invalid ? 2 : 1
            ))
            .accessibilityLabel(label)
            .modifier(DesktopOptionalIdentifier(identifier: identifier))
        }
    }
}

private struct DesktopOptionalIdentifier: ViewModifier {
    let identifier: String?
    func body(content: Content) -> some View {
        if let identifier { content.accessibilityIdentifier(identifier) } else { content }
    }
}

/// A plain-language sentence for a failure; the underlying error goes to the log, never the screen.
enum DesktopSettingsError {
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "settings")

    static func sentence(_ error: Error, _ fallback: String) -> String {
        log.error("\(fallback, privacy: .public) — \(String(describing: error), privacy: .private)")
        if let url = error as? URLError, [.notConnectedToInternet, .timedOut, .cannotConnectToHost, .networkConnectionLost]
            .contains(url.code) {
            return "Omnesis couldn’t reach your library. Try again in a moment."
        }
        return fallback
    }

    /// A Settings action's failure as the sentence a ``DesktopActionButton`` shows under itself.
    /// Cancellation stays cancellation, so a page that left its library shows no error.
    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? {
            message
        }
    }

    static func failure(_ error: Error, _ fallback: String) -> Error {
        error is CancellationError ? error : Failure(message: sentence(error, fallback))
    }

    static func record(_ error: Error, _ context: String) {
        log.error("\(context, privacy: .public) — \(String(describing: error), privacy: .private)")
    }
}

extension View {
    /// Keeps a Settings page current while it is visible: loads now, then every `interval`, and again
    /// whenever the app becomes active.
    func desktopSettingsKeepsCurrent(
        every interval: @escaping @MainActor () -> Duration,
        id: some Equatable = 0,
        _ load: @escaping @MainActor () async -> Void
    ) -> some View {
        task(id: id) {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: interval())
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { await load() }
        }
    }
}

#Preview("Settings · Light") {
    DesktopSettingsView().environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .light)
        .frame(width: 860, height: 640)
}

#Preview("Settings · Dark") {
    DesktopSettingsView().environment(DesktopStore.preview()).environment(\.desktopAppearanceOverride, .dark)
        .frame(width: 860, height: 640)
}
