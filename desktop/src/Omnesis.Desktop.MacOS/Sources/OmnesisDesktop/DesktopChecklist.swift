// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import os
import SwiftUI

// Building blocks for setup, onboarding and the app's status chrome.

/// One requirement: a coloured status icon, three to six words, an optional one-line detail shown only
/// while something is wrong, and at most one trailing action.
struct DesktopChecklistRow<Action: View>: View {
    let kind: DesktopStatusKind
    let title: String
    var detail: String?
    @ViewBuilder var action: () -> Action

    var body: some View {
        HStack(alignment: .center, spacing: DesktopDesignTokens.Space.medium) {
            Group {
                if kind == .working {
                    DesktopActivityIndicator().controlSize(.small)
                } else {
                    Image(systemName: kind.symbol).font(.system(size: 16, weight: .semibold)).foregroundStyle(kind.color)
                }
            }.frame(width: 20, height: 20).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(kind == .working ? .regular : .medium))
                    .foregroundStyle(DesktopTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            action()
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
        .frame(minHeight: 44)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(title))
        .accessibilityValue(Text(Self.spoken(kind)))
    }

    static func spoken(_ kind: DesktopStatusKind) -> String {
        switch kind {
        case .ready: "Done"
        case .working: "Checking"
        case .attention: "Needs you"
        case .failed: "Not working"
        case .paused: "Paused"
        case .off: "Off"
        }
    }
}

extension DesktopChecklistRow where Action == EmptyView {
    init(kind: DesktopStatusKind, title: String, detail: String? = nil) {
        self.init(kind: kind, title: title, detail: detail, action: { EmptyView() })
    }
}

/// A large choice for a decision with two or three answers: icon, name, one line, and a selection ring.
struct DesktopChoiceCard: View {
    let symbol: String
    let title: String
    let detail: String
    var footnote: String?
    let selected: Bool
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                HStack(alignment: .top) {
                    Image(systemName: symbol).font(.system(size: 24, weight: .regular)).foregroundStyle(DesktopTheme.accent)
                        .frame(width: 44, height: 44)
                        .background(DesktopTheme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
                    Spacer()
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.decorative)
                }
                Text(title).font(DesktopDesignTokens.Typography.section).padding(.top, DesktopDesignTokens.Space.xSmall)
                Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if let footnote {
                    Text(footnote).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 168, alignment: .topLeading)
            .padding(DesktopDesignTokens.Space.regular)
            .background(hovered ? DesktopTheme.hover : DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
                .strokeBorder(selected ? DesktopTheme.accent : DesktopTheme.border, lineWidth: selected ? 2 : 1))
            .contentShape(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel(Text([title, detail, footnote].compactMap { $0 }.joined(separator: ". ")))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// A calm one-line strip above a page, shown only when something needs the person: an icon, a
/// sentence, and one action.
struct DesktopStatusStrip: View {
    let kind: DesktopStatusKind
    let text: String
    let actionTitle: String
    var identifier = "status-strip"
    /// A second, quieter choice that stops this reminder, when the strip offers one.
    var dismissTitle: String?
    var dismiss: () -> Void = {}
    let action: () -> Void

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Image(systemName: kind.symbol).font(.system(size: 14, weight: .semibold)).foregroundStyle(kind.color)
                .accessibilityHidden(true)
            Text(text).font(DesktopDesignTokens.Typography.secondary.weight(.medium)).lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(identifier + "-label")
            Spacer(minLength: DesktopDesignTokens.Space.medium)
            if let dismissTitle {
                Button(dismissTitle, action: dismiss).buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                    .font(DesktopDesignTokens.Typography.secondary)
                    .accessibilityIdentifier(identifier + "-dismiss")
            }
            Button(actionTitle, action: action).buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier(identifier + "-action")
        }
        .padding(.leading, DesktopDesignTokens.Space.regular).padding(.trailing, DesktopDesignTokens.Space.small)
        .padding(.vertical, 6)
        .background(
            kind == .attention ? DesktopTheme.warningSurface : kind.tint,
            in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large)
        )
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(kind.color.opacity(kind == .attention ? 0.45 : 0.25)))
        .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin).padding(.top, DesktopDesignTokens.Space.medium)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(identifier)
    }
}

/// The library's overall state in two or three words, for the sidebar footer and the menu bar.
@MainActor
struct DesktopLibraryStatus: Equatable {
    let kind: DesktopStatusKind
    let label: String
    /// Whether opening Setup is the useful thing to do from the status.
    let needsPerson: Bool

    init(kind: DesktopStatusKind, label: String, needsPerson: Bool = false) {
        self.kind = kind
        self.label = label
        self.needsPerson = needsPerson
    }

    static func of(_ store: DesktopStore) -> Self {
        if store.state.retired == true { return .init(kind: .off, label: "Not set up") }
        guard store.state.canOpenLibrary else {
            if store.failure != nil || store.state.phase == .error { return .init(kind: .failed, label: "Not running") }
            if store.state.stopped == true { return .init(kind: .off, label: "Stopped") }
            if store.startupCancelled, !store.launchingRuntime { return .init(kind: .off, label: "Not running") }
            if store.state.startProblem != nil { return .init(kind: .failed, label: "Can’t start") }
            return .init(kind: .working, label: store.state.phase == .waiting ? "Connecting…" : "Setting up…")
        }
        if store.requiredSetupReady { return .init(kind: .ready, label: "Ready") }
        if store.requiredSetupNeedsAction { return .init(kind: .attention, label: "Needs you", needsPerson: true) }
        return .init(kind: .working, label: "Checking…")
    }
}

/// What a failure means for the person: one plain sentence and one action. The raw text is logged,
/// never shown.
@MainActor
enum DesktopFailureNotice {
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "ui")

    enum Action: Equatable { case restart, dismiss }

    static func message(for failure: String, libraryOpen: Bool) -> String {
        if isPlain(failure) { return failure }
        return libraryOpen ? "Something didn’t work. Please try again." : "Omnesis couldn’t start on this Mac."
    }

    static func action(libraryOpen: Bool) -> Action {
        libraryOpen ? .dismiss : .restart
    }

    static func record(_ failure: String) {
        log.error("Shown failure: \(failure, privacy: .private)")
    }

    /// A sentence the app wrote for people: short, one line, ending in a full stop, with no codes,
    /// paths, addresses or programmer punctuation.
    nonisolated static func isPlain(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (8 ... 200).contains(trimmed.count), let first = trimmed.first, first.isUppercase,
              let last = trimmed.last, ".…!?".contains(last), !trimmed.contains("\n") else { return false }
        let markers = ["://", "/Users/", "/private/", "/tmp/", "Error Domain", "NSError", "{", "}", "[", "]", "=", "`", "0x",
                       "errno", "ECONN", "ENOENT", "EACCES", "exit code", "status code", "stack trace", ".swift",
                       ".js", ".mjs", "undefined", "null", "Exception", "Optional("]
        if markers.contains(where: trimmed.contains) { return false }
        // Error numbers such as "(-3811)" or "error 13".
        if trimmed.range(of: #"\(-?\d+\)|error -?\d+|\d{3,}"#, options: [.regularExpression, .caseInsensitive]) != nil { return false }
        return true
    }
}
