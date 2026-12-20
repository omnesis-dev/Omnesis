// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// Animate one highlight across the placeholder shapes. Never drive the parent page's layout
/// or any live data with a timer. An inactive window or Reduce Motion gets the static shapes.
private struct DesktopShimmer: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content.overlay {
            if !reduceMotion, phase == .active {
                Sweep().mask(content).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
    }

    private struct Sweep: View {
        @State private var trailing = false

        var body: some View {
            GeometryReader { bounds in
                LinearGradient(
                    colors: [.clear, DesktopTheme.ink.opacity(0.10), .clear],
                    startPoint: .leading, endPoint: .trailing
                )
                .frame(width: bounds.size.width * 0.6)
                .offset(x: bounds.size.width * (trailing ? 1 : -0.6))
            }
            .onAppear {
                withAnimation(.linear(duration: 1.45).repeatForever(autoreverses: false)) { trailing = true }
            }
        }
    }
}

/// Visible but non-interactive placeholders. No real names, actions or text are laid out.
struct DesktopLoadingRows: View {
    enum Style { case list, people, chat, cards, compact, detail }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var count = 4
    var style: Style = .list

    var body: some View {
        placeholders
            .allowsHitTesting(false)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Loading")
            .transition(.opacity.animation(DesktopDesignTokens.Motion.transition(reduceMotion: reduceMotion)))
    }

    @ViewBuilder private var placeholders: some View {
        switch style {
        case .list, .people:
            DesktopRowGroup {
                VStack(spacing: 0) {
                    ForEach(0 ..< count, id: \.self) { index in
                        if index > 0 { DesktopRowSeparator() }
                        row(index).padding(DesktopDesignTokens.Space.medium)
                    }
                }
                .modifier(DesktopShimmer())
            }
        case .cards:
            VStack(spacing: DesktopDesignTokens.Space.section) {
                ForEach(0 ..< count, id: \.self) { index in
                    row(index)
                        .modifier(DesktopShimmer())
                        .padding(DesktopDesignTokens.Space.regular)
                        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                }
            }
        case .compact, .detail, .chat:
            VStack(alignment: .leading, spacing: style == .chat ? DesktopDesignTokens.Space.section : DesktopDesignTokens.Space.medium) {
                ForEach(0 ..< count, id: \.self) { index in
                    if style == .chat, index.isMultiple(of: 2) {
                        bar(width: 220, height: 34).frame(maxWidth: .infinity, alignment: .trailing)
                    } else if style == .chat {
                        lines(index)
                    } else {
                        bar(width: style == .detail ? (index % 3 == 2 ? 280 : 650) : (index.isMultiple(of: 2) ? 160 : 210))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(DesktopShimmer())
        }
    }

    private func row(_ index: Int) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            RoundedRectangle(cornerRadius: style == .list ? DesktopDesignTokens.Radius.control : 14)
                .fill(DesktopTheme.selected).frame(width: 28, height: 28)
            lines(index)
            if style == .cards { bar(width: 100, height: DesktopDesignTokens.Control.height) }
        }
    }

    private func lines(_ index: Int) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            bar(width: style == .chat ? 510 : (index.isMultiple(of: 2) ? 180 : 136))
            bar(width: index.isMultiple(of: 2) ? 270 : 340, height: 8).opacity(0.75)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func bar(width: CGFloat, height: CGFloat = 10) -> some View {
        RoundedRectangle(cornerRadius: min(height / 2, DesktopDesignTokens.Radius.large))
            .fill(DesktopTheme.selected).frame(maxWidth: width).frame(height: height)
    }
}

/// Small inline feedback for work that has no predictable result shape, such as saving.
struct DesktopActivityIndicator: View {
    @Environment(\.controlSize) private var size
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    let label: String?

    init(_ label: String? = nil) { self.label = label }

    var body: some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            Image(systemName: "ellipsis")
                .font(.system(size: size == .mini ? 11 : size == .large ? 24 : 15, weight: .bold))
                .foregroundStyle(DesktopTheme.accent)
                .symbolEffect(.variableColor.iterative, isActive: phase == .active && !reduceMotion)
            if let label { Text(label) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label ?? "Working")
    }
}
