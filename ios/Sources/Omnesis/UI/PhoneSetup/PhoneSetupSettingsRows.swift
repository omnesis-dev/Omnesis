// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Settings row that reopens phone setup at Choose.
struct PhoneSetupSettingsRow: View {
    let summary: PhoneSetupSourceSummary
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 12) {
                Image(systemName: "iphone")
                    .font(.title3)
                    .foregroundStyle(Theme.accent)
                    .frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Set up this iPhone")
                        .font(.body)
                        .foregroundStyle(Theme.textPrimary)
                    Text("\(summary.enabled) of \(summary.available) sources on")
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.textMuted)
                    .frame(width: 44, height: 44, alignment: .trailing)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}

#if DEBUG
#Preview("Settings — phone setup rows") {
    Form {
        Section("This iPhone") {
            PhoneSetupSettingsRow(summary: PhoneSetupSourceSummary(enabled: 1, available: 4)) {}
        }
        .listRowBackground(Theme.bgSecondary)
        Section("What's sent") {
            if let ledger = PhotosSetupStep.copy.ledger {
                PhoneSetupLedgerView(ledger: ledger, style: .plain)
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }
    .scrollContentBackground(.hidden)
    .background(Theme.bgPrimary)
    .omnesisColorScheme()
}
#endif
#endif
