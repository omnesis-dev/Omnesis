// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

@MainActor
struct DesktopStatusPopover: View {
    typealias Command = DesktopStatusMenu.Command
    private typealias Space = DesktopDesignTokens.Space
    private typealias Typography = DesktopDesignTokens.Typography
    let model: DesktopStatusMenuModel
    let perform: @MainActor (Command) -> Void

    @AppStorage(DesktopAppearance.storageKey) private var appearance = DesktopAppearance.system.rawValue
    @Environment(\.desktopAppearanceOverride) private var previewAppearance

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Space.regular) {
                DesktopBlueMark(size: 36)
                VStack(alignment: .leading, spacing: Space.xSmall) {
                    Text("Omnesis").font(Typography.section)
                    HStack(spacing: Space.small) {
                        Circle().fill(model.statusKind.color).frame(width: 9, height: 9)
                        Text(model.location).font(Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    }
                }
            }
            .padding(.horizontal, Space.medium)
            .padding(.vertical, Space.small)
            separator
            if model.libraryOpen {
                if model.statusTarget != nil {
                    action(.status, model.status, model.statusKind.symbol, tint: model.statusKind.color)
                } else {
                    row(model.status, model.statusKind.symbol, tint: model.statusKind.color)
                }
                if let summary = model.sourceSummary {
                    action(.sources, summary, "square.grid.2x2")
                }
                separator
            }
            action(.ask, "Ask Omnesis", "square.and.pencil", enabled: model.libraryOpen)
            action(.search, "Search anything…", "magnifyingglass", enabled: model.libraryOpen)
            action(.tell, "Tell Omnesis", "mic", enabled: model.libraryOpen)
            action(.open, "Open Omnesis", "macwindow")
            separator
            if let title = model.pauseTitle {
                action(.pause, title, model.paused ? "play.circle" : "pause.circle", enabled: !model.pauseInProgress)
            }
            HStack(spacing: Space.xSmall) {
                action(.sync, "Sync Now", "arrow.triangle.2.circlepath", enabled: model.canSync)
                icon(.settings, "Settings", "gearshape")
                icon(.quit, "Quit Omnesis", "power")
            }
            Text(model.quitNote)
                .font(Typography.metadata)
                .foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Space.medium)
                .padding(.vertical, Space.xSmall)
        }
        .padding(Space.medium)
        .frame(width: 336)
        .fixedSize(horizontal: false, vertical: true)
        .font(Typography.body)
        .foregroundStyle(DesktopTheme.ink)
        .background(DesktopTheme.elevated.opacity(0.94))
        .preferredColorScheme((previewAppearance ?? DesktopAppearance(rawValue: appearance))?.colorScheme)
    }

    private var separator: some View {
        Rectangle().fill(DesktopTheme.border).frame(height: 1)
            .padding(.horizontal, Space.small)
            .padding(.vertical, Space.small)
    }

    private func row(_ title: String, _ symbol: String, tint: Color) -> some View {
        HStack(spacing: Space.regular) {
            Image(systemName: symbol).font(.system(size: DesktopDesignTokens.Icon.standard))
                .foregroundStyle(tint).frame(width: 20).accessibilityHidden(true)
            Text(title).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, Space.medium)
        .padding(.vertical, Space.xSmall)
        .frame(maxWidth: .infinity, minHeight: DesktopDesignTokens.Control.iconTarget, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func action(_ command: Command, _ title: String, _ symbol: String, enabled: Bool = true, tint: Color = DesktopTheme.secondary) -> some View {
        Button { perform(command) } label: { row(title, symbol, tint: tint) }
            .buttonStyle(StatusActionStyle())
            .accessibilityIdentifier("menu-\(command)")
            .accessibilityLabel(title)
            .disabled(!enabled)
    }

    private func icon(_ command: Command, _ title: String, _ symbol: String) -> some View {
        Button { perform(command) } label: {
            Image(systemName: symbol).font(.system(size: DesktopDesignTokens.Icon.standard))
                .frame(width: DesktopDesignTokens.Control.iconTarget, height: DesktopDesignTokens.Control.iconTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(StatusActionStyle())
        .accessibilityIdentifier("menu-\(command)")
        .accessibilityLabel(title)
        .help(title)
    }
}

private struct StatusActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @State private var hovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                if enabled, hovered || configuration.isPressed {
                    RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control)
                        .fill(configuration.isPressed ? DesktopTheme.pressed : DesktopTheme.hover)
                }
            }
            .opacity(enabled ? 1 : 0.5)
            .onHover { hovered = $0 }
    }
}
