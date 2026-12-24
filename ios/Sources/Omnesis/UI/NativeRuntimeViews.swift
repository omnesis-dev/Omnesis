// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

extension ModelManagement {
    /// The models built into the gateway's operating system for a role, runnable or not. The
    /// picker shows them first, each with a page of its own.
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

/// What a model built into the gateway's Mac does, then a button to use it, or what to set up on the Mac first.
@available(iOS 17.0, *)
struct NativeRuntimePage: View {
    let runtime: NativeRuntimeStatus
    let busy: Bool
    let onUse: () -> Void

    var body: some View {
        Form {
            Section { PageHeader(title: runtime.name, detail: runtime.about) }
            if let hint = runtime.setupHint {
                Section {
                    GatewaySettingsNote(text: hint, symbol: "exclamationmark.triangle", tint: Theme.warning)
                        .hairlineFromEdge()
                    if let command = runtime.setupCommand { GatewaySettingsCopyRow(text: command) }
                }
                .groupedRows()
            } else {
                Section {
                    Button(String(localized: "Use \(runtime.name)"), action: onUse)
                        .buttonStyle(GroupedConfirmButtonStyle())
                        .disabled(busy)
                        .pageButtonRow()
                }
            }
        }
        .groupedPage()
        .navigationBarTitleDisplayMode(.inline)
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("NativeRuntimePage — ready") {
    NativeRuntimePage(runtime: ModelsPreviewData.nativeRuntimes()[1], busy: false, onUse: {})
}

@available(iOS 17.0, *)
#Preview("NativeRuntimePage — needs setup") {
    NativeRuntimePage(runtime: ModelsPreviewData.nativeRuntimes(issue: "tools-missing")[0], busy: false, onUse: {})
}
#endif
#endif
