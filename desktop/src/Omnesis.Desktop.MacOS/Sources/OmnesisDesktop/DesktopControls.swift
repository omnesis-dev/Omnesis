// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

struct DesktopButtonStyle: ButtonStyle {
    var primary = false
    var iconOnly = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.isFocused) private var focused
    @Environment(\.desktopContrast) private var contrast
    @State private var hovered = false

    func makeBody(configuration: Configuration) -> some View {
        let destructive = configuration.role == .destructive
        configuration.label.font(DesktopDesignTokens.Typography.button)
            .padding(.horizontal, iconOnly ? 0 : DesktopDesignTokens.Control.horizontalPadding)
            .padding(.vertical, iconOnly ? 0 : 6)
            .frame(
                width: iconOnly ? DesktopDesignTokens.Control.iconTarget : nil,
                height: iconOnly ? DesktopDesignTokens.Control.iconTarget : nil
            )
            .frame(minHeight: iconOnly ? nil : DesktopDesignTokens.Control.height)
            .foregroundStyle(foreground(destructive: destructive))
            .background(
                background(pressed: configuration.isPressed, destructive: destructive),
                in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control)
            )
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control).strokeBorder(
                boundary,
                lineWidth: contrast == .increased ? 2 : 1
            ))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium).strokeBorder(
                enabled && focused ? DesktopTheme.focusRing : Color.clear,
                lineWidth: 2
            ).padding(-3))
            .onHover { hovered = $0 }
    }

    private var boundary: Color {
        if contrast == .increased { return DesktopTheme.strongBorder }
        return !primary && !iconOnly ? DesktopTheme.border : .clear
    }

    private func foreground(destructive: Bool) -> Color {
        if !enabled { return DesktopTheme.muted }
        if primary { return destructive ? DesktopTheme.dangerInk : DesktopTheme.primaryInk }
        if destructive { return DesktopTheme.danger }
        return DesktopTheme.ink
    }

    private func background(pressed: Bool, destructive: Bool) -> Color {
        if !enabled { return primary ? DesktopTheme.disabled : .clear }
        if primary {
            if destructive { return pressed ? DesktopTheme.dangerPressed : hovered ? DesktopTheme.dangerHover : DesktopTheme.danger }
            return pressed ? DesktopTheme.primaryPressed : hovered ? DesktopTheme.primaryHover : DesktopTheme.primary
        }
        if destructive, pressed || hovered { return DesktopTheme.dangerSurface }
        if pressed { return DesktopTheme.pressed }
        if hovered { return DesktopTheme.hover }
        return iconOnly ? .clear : DesktopTheme.surface
    }
}

/// Keeps textual links distinguishable from ordinary prose without replacing native activation.
private struct DesktopTextLinkModifier: ViewModifier {
    @Environment(\.isEnabled) private var enabled

    func body(content: Content) -> some View {
        content
            .buttonStyle(.link)
            .foregroundStyle(enabled ? DesktopTheme.accent : DesktopTheme.muted)
            .underline(enabled)
    }
}

extension Button {
    /// For a command that reads as a link, in or beside a sentence.
    func desktopTextLink() -> some View {
        modifier(DesktopTextLinkModifier())
    }
}

extension Link {
    /// For a link in or beside a sentence.
    func desktopTextLink() -> some View {
        modifier(DesktopTextLinkModifier())
    }

    /// For a link on a line of its own: a button like the others.
    func desktopButtonLink() -> some View {
        buttonStyle(DesktopButtonStyle())
    }
}

/// What a person types in, one line or several: its fill, its edge, and the ring the system draws around what has the keyboard.
private struct DesktopFieldModifier: ViewModifier {
    let area: Bool
    let invalid: Bool
    let short: Bool
    @FocusState private var focused: Bool
    @Environment(\.isEnabled) private var enabled
    @Environment(\.desktopContrast) private var contrast

    func body(content: Content) -> some View {
        content
            .focused($focused)
            // The system dims the text of a field that is off; a paler color here would leave it unreadable.
            .foregroundStyle(DesktopTheme.ink)
            .padding(area ? .all : .horizontal, area ? DesktopDesignTokens.Space.xSmall : 7)
            .frame(maxWidth: short ? DesktopDesignTokens.Control.shortFieldWidth : nil)
            .frame(height: area ? nil : DesktopDesignTokens.Control.fieldHeight)
            .background {
                // A click beside the text starts typing, as it does in the system's own fields.
                RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control)
                    .fill(enabled ? DesktopTheme.elevated : DesktopTheme.surface)
                    .onTapGesture { focused = true }
                    .accessibilityHidden(true)
            }
            .overlay {
                RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control)
                    .strokeBorder(edge, lineWidth: contrast == .increased ? 2 : 1)
                    .allowsHitTesting(false)
            }
            .overlay {
                RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.control + 3)
                    .strokeBorder(focused ? Color(nsColor: .keyboardFocusIndicatorColor) : .clear, lineWidth: 3)
                    .padding(-3).allowsHitTesting(false)
            }
    }

    private var edge: Color {
        if invalid { return DesktopTheme.danger }
        return contrast == .increased ? DesktopTheme.strongBorder : DesktopTheme.fieldBorder
    }
}

extension View {
    /// One line of typed text: a `TextField` or a `SecureField`. `short` is for a value of a few characters.
    func desktopField(invalid: Bool = false, short: Bool = false) -> some View {
        textFieldStyle(.plain).modifier(DesktopFieldModifier(area: false, invalid: invalid, short: short))
    }

    /// Several lines of typed text: a `TextEditor`.
    func desktopTextArea(invalid: Bool = false) -> some View {
        scrollContentBackground(.hidden).modifier(DesktopFieldModifier(area: true, invalid: invalid, short: false))
    }
}
