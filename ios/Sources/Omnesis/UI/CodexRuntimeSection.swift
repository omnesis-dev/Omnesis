// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Codex program on the gateway: its version, and updating it. Shows nothing on a gateway
/// that cannot update it.
@available(iOS 17.0, *)
struct CodexRuntimeSection: View {
    let resource: GatewaySettingsResource<CodexRuntimeUpdate>
    var update: () -> Void = {}
    var cancel: () -> Void = {}

    var body: some View {
        if let value = resource.value, value.plan != nil || value.operation != nil {
            Section {
                GroupedRow(
                    title: String(localized: "Codex runtime"),
                    caption: value.plan?.currentVersion.map { String(localized: "Installed \($0)") }
                )
                if let operation = value.operation { progress(operation) }
                if value.operation?.finished != false { action(value.plan) }
                if let failure = resource.failure {
                    GroupedOutcome(text: GatewayErrorView.classify(failure).detail(for: "make that change"), failed: true)
                }
            }
            .groupedRows()
        }
    }

    @ViewBuilder
    private func progress(_ operation: CodexRuntimeUpdate.Operation) -> some View {
        if !operation.finished {
            GatewaySettingsWaitingRow(text: state(operation))
        } else if ["failed", "rolled-back"].contains(operation.state) {
            GroupedOutcome(text: said(operation), failed: true)
        } else {
            GatewaySettingsNote(text: said(operation))
        }
        if operation.cancellable {
            GroupedActionRow(title: String(localized: "Cancel"), action: cancel).disabled(resource.busy != nil)
        }
    }

    /// How it ended, why, and the models it brought.
    private func said(_ operation: CodexRuntimeUpdate.Operation) -> String {
        var lines = [state(operation)]
        if let reason = operation.reason { lines.append(reason) }
        if operation.state == "complete", let models = operation.newModels, !models.isEmpty {
            lines.append(String(localized: "New models available: \(models.joined(separator: ", "))"))
        }
        return lines.joined(separator: "\n")
    }

    private func state(_ operation: CodexRuntimeUpdate.Operation) -> String {
        switch operation.state {
        case "complete": String(localized: "Codex updated to \(operation.toVersion ?? "").")
        case "rolled-back": String(localized: "Update failed; the previous runtime is still active.")
        case "canceled": String(localized: "Runtime update canceled.")
        case "failed": String(localized: "Runtime update failed.")
        case "waiting-for-turns":
            String(localized: "Waiting for Codex to finish what it is doing: \((operation.activeTurns ?? 0).formatted())")
        default: String(localized: "Updating Codex…")
        }
    }

    @ViewBuilder
    private func action(_ plan: CodexRuntimeUpdate.Plan?) -> some View {
        if plan?.action == "external" {
            GatewaySettingsNote(text: String(localized:
                "Runtime managed externally. Update it outside Omnesis, then restart the gateway."))
        } else if plan?.action == "update" || plan?.action == "repair" {
            GroupedActionRow(
                title: plan?.action == "repair" ? String(localized: "Repair runtime") : String(localized: "Update runtime"),
                caption: plan?.canUpdate == false ? plan?.reason : nil,
                running: resource.busy != nil,
                action: update
            )
            .disabled(plan?.canUpdate == false)
        }
    }
}
#endif
