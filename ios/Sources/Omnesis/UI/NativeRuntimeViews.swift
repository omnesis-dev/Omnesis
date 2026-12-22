// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

extension ModelManagement {
    /// The models built into the gateway's operating system for a role, runnable or not. The
    /// picker shows them first, each with its own pane.
    static func nativeRuntimes(capabilityRole: String, overview: ModelsOverview) -> [NativeRuntimeStatus] {
        (overview.inference.nativeRuntimes ?? []).filter { $0.role == capabilityRole }
    }

    /// Choosing a built-in runtime assigns its bare id.
    static func nativeOption(_ runtime: NativeRuntimeStatus) -> PickerOption {
        PickerOption(
            id: runtime.id,
            providerId: "local",
            label: runtime.name,
            detail: "Local",
            apply: .assign(value: runtime.id)
        )
    }
}

/// The model picker's card for a model built into the gateway's Mac.
@available(iOS 17.0, *)
struct NativeRuntimeCard: View {
    let runtime: NativeRuntimeStatus
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: "laptopcomputer")
                    .font(.system(size: 20))
                    .foregroundStyle(Theme.textPrimary)
                    .frame(height: 24)
                    .accessibilityHidden(true)
                Text(runtime.name)
                    .scaledFont(size: 14, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(1)
                Text(runtime.available
                    ? String(localized: "Built into the gateway's Mac")
                    : String(localized: "Needs setup"))
                    .scaledFont(size: 11)
                    .foregroundStyle(Theme.textMuted)
                    .lineLimit(2)
            }
            .padding(Theme.Spacing.md)
            .frame(maxWidth: .infinity, minHeight: 92, alignment: .topLeading)
            .background(Theme.bgSecondary)
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.large)
                    .stroke(Theme.border, lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// What the runtime does, then a button to use it, or what to set up on the Mac first.
@available(iOS 17.0, *)
struct NativeRuntimePane: View {
    let runtime: NativeRuntimeStatus
    let busy: Bool
    let onBack: () -> Void
    let onUse: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                Button(action: onBack) {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 12, weight: .semibold))
                        Text(String(localized: "Back"))
                            .scaledFont(size: 14, weight: .semibold)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Theme.accent)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                Label(runtime.name, systemImage: "laptopcomputer")
                    .scaledFont(size: 17, weight: .semibold)
                    .foregroundStyle(Theme.textPrimary)

                if let about = runtime.about {
                    Text(about)
                        .scaledFont(size: 14)
                        .foregroundStyle(Theme.textSecondary)
                }

                if let hint = runtime.setupHint {
                    setup(hint)
                } else {
                    Button(action: onUse) {
                        Text(String(localized: "Use \(runtime.name)"))
                            .scaledFont(size: 15, weight: .semibold)
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, Theme.Spacing.md)
                            .background(Theme.accent)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                }
            }
            .padding(Theme.Spacing.lg)
        }
    }

    private func setup(_ hint: String) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(hint)
                .scaledFont(size: 14)
                .foregroundStyle(Theme.textPrimary)
            if let command = runtime.setupCommand {
                Text(command)
                    .scaledFont(size: 13, design: .monospaced)
                    .foregroundStyle(Theme.textPrimary)
                    .textSelection(.enabled)
            }
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.warning.opacity(0.10))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("NativeRuntimePane — ready") {
    NativeRuntimePane(runtime: ModelsPreviewData.nativeRuntimes()[1], busy: false, onBack: {}, onUse: {})
        .background(Theme.bgPrimary)
}

@available(iOS 17.0, *)
#Preview("NativeRuntimePane — needs setup") {
    NativeRuntimePane(
        runtime: ModelsPreviewData.nativeRuntimes(issue: "tools-missing")[0], busy: false, onBack: {}, onUse: {}
    )
    .background(Theme.bgPrimary)
}
#endif
#endif
