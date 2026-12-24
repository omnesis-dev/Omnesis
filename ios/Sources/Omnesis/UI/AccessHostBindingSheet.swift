// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Binds a connection to an agent host, changes the host it is bound to, or unbinds it. The host's published keys
/// can be read first, before anything depends on them.
@available(iOS 17.0, *)
struct AccessHostBindingSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let connection: AccessConnectionDetail
    let binding: AccessHostBinding?
    let audiences: [String]
    let saved: () async -> Void
    @State private var issuer: String
    @State private var audience: String
    @State private var checked: AccessHostCheck?
    @State private var confirmingUnbind = false
    @State private var busy = false
    @State private var problem: String?

    init(
        connection: AccessConnectionDetail,
        binding: AccessHostBinding?,
        audiences: [String],
        previewIssuer: String? = nil,
        previewCheck: AccessHostCheck? = nil,
        saved: @escaping () async -> Void
    ) {
        self.connection = connection
        self.binding = binding
        self.saved = saved
        // An address the gateway no longer lists stays a choice for the binding that names it.
        self.audiences = binding.map { audiences.contains($0.audience) ? audiences : [$0.audience] + audiences } ?? audiences
        _issuer = State(initialValue: previewIssuer ?? binding?.issuer ?? "")
        _audience = State(initialValue: binding?.audience ?? audiences.first ?? "")
        _checked = State(initialValue: previewCheck)
    }

    private var typedIssuer: String {
        issuer.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var changesHost: Bool {
        guard let binding else { return false }
        return accessIssuerOrigin(issuer) != binding.issuer || audience != binding.audience
    }

    private var ready: Bool {
        !typedIssuer.isEmpty && !audience.isEmpty && (binding == nil || changesHost)
    }

    var body: some View {
        GroupedSheet(
            title: String(localized: "Agent host"),
            confirm: .init(title: binding == nil ? String(localized: "Bind") : String(localized: "Save"), enabled: ready) {
                Task { await save() }
            },
            busy: busy
        ) {
            Section {
                PageHeader(title: connection.name, detail: String(localized: """
                Bind this connection to the agent host that calls through it, so each of the host's agents gets its own access level. \
                Every tool call must then carry the host's signature naming the agent and the person it acts for; a call without one \
                is refused. The connection's own level stays the most any agent can read.
                """))
            }
            if problem != nil || changesHost { warnings }
            address
            gateway
            if binding != nil { unbinding }
        }
    }

    private var warnings: some View {
        Section {
            AccessProblemRow(text: problem)
            if changesHost {
                GatewaySettingsNote(
                    text: String(localized: """
                    Changing the host or the address removes every agent level and default given on this connection.
                    """),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
            }
        }
        .groupedRows()
    }

    private var address: some View {
        Section {
            TextField(
                String(localized: "Host address (issuer)"),
                text: $issuer,
                prompt: Text(verbatim: "https://agents.example.com")
            )
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .onChange(of: issuer) { checked = nil }
            Button(String(localized: "Check host")) { Task { await check() } }
                .disabled(typedIssuer.isEmpty)
                .joinedBelow(checked != nil)
            if let checked {
                GatewaySettingsNote(
                    text: checked.message,
                    symbol: checked.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill",
                    tint: checked.ok ? Theme.success : Theme.danger
                )
                .joinedAbove()
            }
        } header: {
            Text(String(localized: "Host address (issuer)"))
        } footer: {
            Text(String(localized: "The gateway reads the host's public keys from this address's /.well-known/jwks.json."))
        }
        .groupedRows()
    }

    private var gateway: some View {
        Section {
            ForEach(audiences, id: \.self) { value in
                GroupedChoice(selected: value == audience) { audience = value } label: {
                    Text(verbatim: value).font(Theme.monospace(size: 14)).foregroundStyle(Theme.textPrimary)
                }
            }
        } header: {
            Text(String(localized: "This gateway's address, as the host saved it"))
        } footer: {
            Text(audiences.isEmpty
                ? String(localized: "This gateway lists no MCP address to bind to. Set one up in Settings, Connectivity first.")
                : String(localized: "Each signature must name exactly this address."))
        }
        .groupedRows()
    }

    private var unbinding: some View {
        Section {
            Button(String(localized: "Unbind…"), role: .destructive) { confirmingUnbind = true }
                .confirmationDialog(
                    String(localized: "Unbind “\(connection.name)”?"), isPresented: $confirmingUnbind, titleVisibility: .visible
                ) {
                    Button(String(localized: "Unbind"), role: .destructive) { Task { await unbind() } }
                    Button(String(localized: "Keep it"), role: .cancel) {}
                } message: {
                    Text(String(localized: """
                    Its agent levels and defaults are removed, and every agent of the host gets the connection's own level again.
                    """))
                }
        }
        .groupedRows()
    }

    private func check() async {
        checked = nil
        await run { client in
            let result = try await client.checkHost(issuer: typedIssuer)
            checked = result
        }
    }

    private func save() async {
        guard ready else { return }
        await run { client in
            try await client.bindHost(connectionId: connection.id, issuer: typedIssuer, audience: audience)
            await saved()
            dismiss()
        }
    }

    private func unbind() async {
        await run { client in
            try await client.unbindHost(connectionId: connection.id, stepUp: StepUpSystemBrowser.confirm)
            await saved()
            dismiss()
        }
    }

    private func run(_ action: (AccessClient) async throws -> Void) async {
        guard let client = store.access, !busy else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            try await action(client)
        } catch {
            problem = accessActionFailure(
                error,
                known: AccessAgentHostCopy.bindingRefusals,
                fallback: String(localized: "The binding could not be saved.")
            )
        }
    }
}
#endif
