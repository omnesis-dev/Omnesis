// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

extension ModelCredentialEntry {
    var keyLabel: String {
        configured ? String(localized: "Set") : String(localized: "Not set")
    }

    fileprivate var about: String {
        String(localized: "The gateway keeps this key and uses it to call \(providerName). It is never shown again.")
    }
}

/// The key of one provider: whether there is one, replacing it, and clearing it.
@available(iOS 17.0, *)
struct ProviderKeyPage: View {
    private enum Asked {
        case save, refresh, clear
    }

    let entry: ModelCredentialEntry
    var actions = BackendsActions()

    @Environment(AppStore.self) private var store: AppStore?
    @State private var outcome: ActionOutcome?
    @State private var asked: Asked?
    @State private var editing = false
    @State private var confirming = false

    var body: some View {
        Form {
            Section {
                PageHeader(title: entry.providerName, detail: entry.about) {
                    StatusLine(text: entry.keyLabel, color: entry.configured ? Theme.success : Theme.textSecondary)
                }
            }
            if let outcome { Section { GroupedOutcome(outcome) }.groupedRows() }
            Section {
                GroupedActionRow(
                    title: entry.configured ? String(localized: "Replace key") : String(localized: "Set key"),
                    running: asked == .save
                ) { editing = true }
                if entry.configured, entry.providerType == "anthropic" {
                    GroupedActionRow(
                        title: String(localized: "Refresh model list"), running: asked == .refresh, action: refresh
                    )
                }
            }
            .groupedRows()
            if entry.configured {
                Section {
                    GroupedActionRow(title: String(localized: "Clear key"), destructive: true, running: asked == .clear) {
                        confirming = true
                    }
                }
                .groupedRows()
            }
        }
        .groupedPage()
        .disabled(asked != nil)
        .navigationTitle(String(localized: "Provider key"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $editing) {
            SetCredentialSheet(entry: entry) { fields in
                editing = false
                run(.save, failed: "Save failed") {
                    try await actions.setCredentials(entry.fileKey, fields)
                    return "Saved \(entry.providerName) credentials."
                }
            }
        }
        .alert(String(localized: "Clear this key?"), isPresented: $confirming) {
            Button(String(localized: "Clear key"), role: .destructive) {
                run(.clear, failed: "Clear failed") {
                    try await actions.clearCredentials(entry.fileKey)
                    return "Cleared \(entry.providerName) credentials."
                }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: "Anything that uses \(entry.providerName) stops working until you set a key again."))
        }
    }

    /// The gateway asks the provider for its models again.
    private func refresh() {
        guard let admin = store?.admin else { return }
        run(.refresh, failed: "Refresh failed") {
            try await admin.refreshAnthropicModels()
            await actions.reload()
            return "Model list refreshed."
        }
    }

    private func run(_ asking: Asked, failed: String, _ action: @escaping () async throws -> String) {
        asked = asking
        outcome = nil
        Task {
            defer { asked = nil }
            do {
                outcome = try await ActionOutcome(text: action())
            } catch {
                outcome = ActionOutcome(text: "\(failed): \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }
}

/// Field-driven credential form: one input per `spec.fields` entry, masked for
/// `secret` fields. Values are write-only — submitted, never read back. The
/// submit button gates on `ModelManagement.validateCredentialFields` (required +
/// per-field pattern); the gateway re-validates.
@available(iOS 17.0, *)
struct SetCredentialSheet: View {
    let entry: ModelCredentialEntry
    var onSave: ([String: String]) -> Void = { _ in }

    @State private var values: [String: String] = [:]

    private var validation: ModelManagement.CredentialValidation {
        ModelManagement.validateCredentialFields(values, spec: entry.spec)
    }

    private var canSave: Bool {
        if case .valid = validation { return true }
        return false
    }

    var body: some View {
        GroupedSheet(
            title: entry.providerName,
            confirm: .init(title: String(localized: "Save"), enabled: canSave) {
                if case .valid(let cleaned) = validation { onSave(cleaned) }
            }
        ) {
            Section {
                Text(entry.about).font(.subheadline).foregroundStyle(Theme.textSecondary).pageHeaderRow()
            }
            Section {
                ForEach(entry.spec.fields) { field in
                    GroupedField(
                        label: field.label,
                        text: Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 }),
                        placeholder: field.placeholder ?? "",
                        isSecret: field.secret == true,
                        hint: field.patternHint
                    )
                }
            }
            .groupedRows()
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Provider key") {
    NavigationStack { ProviderKeyPage(entry: BackendsPreviewData.credentials()[0]) }
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("SetCredentialSheet") {
    SetCredentialSheet(entry: BackendsPreviewData.credentials()[0])
}
#endif
#endif
