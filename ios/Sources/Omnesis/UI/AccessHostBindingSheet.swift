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
        AccessFrame {
            AccessTopBar(title: connection.name) { AccessBarButton(String(localized: "Cancel")) { dismiss() } }
        } content: {
            AccessScroll { page }.disabled(busy)
        } footer: {
            AccessFooter {
                Button(saveTitle) { Task { await save() } }
                    .buttonStyle(AccessPrimaryButtonStyle())
                    .disabled(busy || !ready)
            }
        }
        .overlay { if confirmingUnbind { unbindDialog } }
    }

    private var saveTitle: String {
        if busy { return String(localized: "Saving…") }
        return binding == nil ? String(localized: "Bind") : String(localized: "Save")
    }

    @ViewBuilder private var page: some View {
        AccessHeader(title: String(localized: "Agent host"), subtitle: String(localized: """
        Bind this connection to the agent host that calls through it, so each of the host's agents gets its own access level. \
        Every tool call must then carry the host's signature naming the agent and the person it acts for; a call without one \
        is refused. The connection's own level stays the most any agent can read.
        """))
        AccessSectionHeading(String(localized: "Host address (issuer)"), first: true)
        TextField(
            String(localized: "Host address (issuer)"),
            text: $issuer,
            prompt: Text(verbatim: "https://agents.example.com").foregroundStyle(AccessUI.muted)
        )
        .keyboardType(.URL)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .modifier(AccessFieldChrome())
        .onChange(of: issuer) { checked = nil }
        note(String(localized: "The gateway reads the host's public keys from this address's /.well-known/jwks.json."))
        Button(String(localized: "Check host")) { Task { await check() } }
            .buttonStyle(AccessSecondaryButtonStyle())
            .disabled(typedIssuer.isEmpty)
            .padding(.top, 12)
        if let checked {
            Text(checked.message)
                .accessText(.rowSecondary, color: checked.ok ? Theme.success : Theme.danger)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 10)
        }
        AccessSectionHeading(String(localized: "This gateway's address, as the host saved it"))
        VStack(spacing: 10) {
            ForEach(audiences, id: \.self) { value in
                AccessOptionCard(title: value, selected: value == audience).onTapGesture { audience = value }
            }
        }
        note(audiences.isEmpty
            ? String(localized: "This gateway lists no MCP address to bind to. Set one up in Settings, Connectivity first.")
            : String(localized: "Each signature must name exactly this address."))
        if changesHost {
            Text(String(localized: "Changing the host or the address removes every agent level and default given on this connection."))
                .accessText(.rowSecondary, color: Theme.danger)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 16)
        }
        AccessProblemText(text: problem)
        if binding != nil {
            Button(String(localized: "Unbind…"), role: .destructive) { confirmingUnbind = true }
                .buttonStyle(AccessDestructiveButtonStyle())
                .padding(.top, AccessUI.sectionGap)
        }
    }

    private var unbindDialog: some View {
        AccessDialog(
            title: String(localized: "Agent host"),
            message: String(localized: """
            Unbind “\(connection.name)”? Its agent levels and defaults are removed, and every agent of the host gets the \
            connection's own level again.
            """),
            actions: [
                .init(title: String(localized: "Keep it")) { confirmingUnbind = false },
                .init(title: String(localized: "Unbind"), destructive: true) {
                    confirmingUnbind = false
                    Task { await unbind() }
                },
            ]
        )
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .accessText(.rowSecondary, color: AccessUI.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 8)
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
