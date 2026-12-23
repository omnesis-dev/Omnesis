// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A source's icon, name and account.
@available(iOS 17.0, *)
struct SourceDetailHeader: View {
    @Environment(AppStore.self) private var store
    let source: SourceRecord

    var body: some View {
        HStack(spacing: Theme.Spacing.md) {
            SourceIconView(sourceId: source.id, store: store, size: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text(store.sourceLabel(forSourceId: source.id) ?? store.sourceDisplayName(forType: source.type))
                    .font(.title3.bold())
                    .foregroundStyle(Theme.textPrimary)
                Text(source.accountId)
                    .scaledFont(size: 12, design: .monospaced)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(1)
            }
            Spacer()
        }
    }
}

/// A row of a source's page that opens another page.
@available(iOS 17.0, *)
struct SourceNavigationRow: View {
    let label: String
    let systemImage: String
    let color: Color

    init(_ label: String, systemImage: String, color: Color) {
        self.label = label
        self.systemImage = systemImage
        self.color = color
    }

    var body: some View {
        HStack(spacing: Theme.Spacing.sm) {
            Image(systemName: systemImage)
                .font(.system(size: 14))
                .foregroundStyle(color)
                .frame(width: 20)
            Text(label)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
            Spacer()
            Image(systemName: "chevron.right")
                .font(.system(size: 11))
                .foregroundStyle(Theme.textMuted)
        }
        .padding(.horizontal, Theme.Spacing.md)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}

/// One fact about a source: what it is and its value.
@available(iOS 17.0, *)
struct SourceFactRow: View {
    let key: String
    let value: String
    let mono: Bool

    init(_ key: String, value: String, mono: Bool = false) {
        self.key = key
        self.value = value
        self.mono = mono
    }

    var body: some View {
        HStack(alignment: .top) {
            Text(key)
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textSecondary)
            Spacer(minLength: 12)
            Text(value)
                .scaledFont(size: 12, design: mono ? .monospaced : nil)
                .foregroundStyle(Theme.textPrimary)
                .multilineTextAlignment(.trailing)
                .lineLimit(2)
        }
    }
}

func sourceStateLabel(_ state: String) -> String {
    switch state {
    case "syncing": "syncing"
    case "synced", "completed": "synced"
    case "error": "error"
    case "needs-auth": "needs auth"
    case "auth-expiring": "expiring"
    case "stale": "stale"
    case "rate-limited": "rate limited"
    case "paused": "paused"
    case "idle": "idle"
    default: state
    }
}
#endif
