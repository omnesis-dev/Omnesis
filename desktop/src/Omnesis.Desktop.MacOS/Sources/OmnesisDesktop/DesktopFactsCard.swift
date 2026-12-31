// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// What is known about one thing, as names and values under each other. Each pair is read as one.
struct DesktopFacts: View {
    let items: [(label: String, value: String)]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(items, id: \.label) { item in
                HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.regular) {
                    Text(item.label).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .frame(width: 130, alignment: .leading)
                    Text(item.value).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// Facts, and what else belongs with them, on one surface.
struct DesktopFactsCard<Content: View>: View {
    var title: String?
    let items: [(label: String, value: String)]
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if let title {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            }
            DesktopFacts(items: items)
            content()
        }
        .padding(DesktopDesignTokens.Space.regular)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.grouped, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityElement(children: .contain)
    }
}

extension DesktopFactsCard where Content == EmptyView {
    init(title: String? = nil, items: [(label: String, value: String)]) {
        self.init(title: title, items: items) { EmptyView() }
    }
}
