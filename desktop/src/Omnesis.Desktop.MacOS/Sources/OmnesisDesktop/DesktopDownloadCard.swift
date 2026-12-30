// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The card that shows how far some work is.
struct DesktopProgressSurface: ViewModifier {
    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(DesktopDesignTokens.Space.regular)
            .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
            .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

/// A download whose size is known: what it is, how much of it is here, and a bar with what can be done beside it.
struct DesktopDownloadCard<Actions: View>: View {
    let title: String
    let bytes: Int64
    let total: Int64
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.semibold))
                Spacer(minLength: 0)
                Text("\(Self.size(bytes)) of \(Self.size(total))").monospacedDigit()
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                ProgressView(value: Double(min(bytes, total)), total: Double(total)).accessibilityLabel(title)
                actions()
            }
        }
        .modifier(DesktopProgressSurface())
        .accessibilityElement(children: .contain)
    }

    private static func size(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

extension DesktopDownloadCard where Actions == EmptyView {
    init(title: String, bytes: Int64, total: Int64) {
        self.init(title: title, bytes: bytes, total: total) { EmptyView() }
    }
}
