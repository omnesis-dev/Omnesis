// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Animate a single highlight, clipped to the placeholder shapes. Removing the
/// overlay stops the repeating animation without affecting layout or data.
struct LoadingShimmer: ViewModifier {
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
                    colors: [.clear, Theme.textPrimary.opacity(0.1), .clear],
                    startPoint: .leading,
                    endPoint: .trailing
                )
                .frame(width: bounds.size.width * 0.6)
                .offset(x: bounds.size.width * (trailing ? 1 : -0.6))
            }
            .onAppear {
                withAnimation(.linear(duration: 1.45).repeatForever(autoreverses: false)) {
                    trailing = true
                }
            }
        }
    }
}

/// For initial reads and page continuations. Keep real controls and any
/// already-loaded content outside the placeholder during a refresh.
struct LoadingSkeleton: View {
    enum Style { case list, people, cards, compact, detail }

    let style: Style
    var count = 4
    var label = String(localized: "Loading…")

    /// Fill an otherwise empty screen with rows below its navigation bar.
    var page: some View {
        padding(Theme.Spacing.lg)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .clipped()
    }

    var body: some View {
        placeholders
            .allowsHitTesting(false)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
    }

    @ViewBuilder
    private var placeholders: some View {
        switch style {
        case .cards:
            VStack(spacing: Theme.Spacing.md) {
                ForEach(0 ..< count, id: \.self) { index in
                    row(index)
                        .modifier(LoadingShimmer())
                        .padding(Theme.Spacing.lg)
                        .background(Theme.bgSecondary, in: .rect(cornerRadius: Theme.Radius.large))
                }
            }
        case .list, .people:
            VStack(spacing: 0) {
                ForEach(0 ..< count, id: \.self) { index in
                    if index > 0 { Divider() }
                    row(index).padding(.vertical, Theme.Spacing.md)
                }
            }
            .modifier(LoadingShimmer())
        case .compact, .detail:
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                ForEach(0 ..< count, id: \.self) { index in
                    if style == .detail {
                        bar(width: index % 3 == 2 ? 190 : 650)
                    } else {
                        bar(width: index.isMultiple(of: 2) ? 160 : 210)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(LoadingShimmer())
        }
    }

    private func row(_ index: Int) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            RoundedRectangle(cornerRadius: style == .people ? 18 : Theme.Radius.medium)
                .fill(Theme.bgTertiary)
                .frame(width: 36, height: 36)
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                bar(width: index.isMultiple(of: 2) ? 150 : 112)
                bar(width: index.isMultiple(of: 2) ? 216 : 270, height: 8).opacity(0.75)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if style == .cards {
                bar(width: 54, height: 26)
            }
        }
    }

    private func bar(width: CGFloat, height: CGFloat = 10) -> some View {
        RoundedRectangle(cornerRadius: min(height / 2, Theme.Radius.large))
            .fill(Theme.bgTertiary)
            .frame(maxWidth: width)
            .frame(height: height)
    }
}

#if DEBUG
struct LoadingSkeletonPreview: View {
    var body: some View {
        VStack(spacing: Theme.Spacing.xl) {
            LoadingSkeleton(style: .people, count: 2)
            LoadingSkeleton(style: .list, count: 2)
            LoadingSkeleton(style: .cards, count: 2)
            LoadingSkeleton(style: .compact, count: 2)
            LoadingSkeleton(style: .detail)
        }
        .padding(Theme.Spacing.lg)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.bgPrimary)
    }
}

#Preview("Loading rows — light") {
    LoadingSkeletonPreview().preferredColorScheme(.light)
}

#Preview("Loading rows — dark") {
    LoadingSkeletonPreview().preferredColorScheme(.dark)
}
#endif
#endif
