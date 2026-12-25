// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Where agents may reach the gateway's MCP server.
@available(iOS 17.0, *)
struct McpAddressesView: View {
    let resource: GatewaySettingsResource<Connectivity>
    @Environment(AppStore.self) private var store
    @State private var refused: Refused?

    private struct Refused {
        let id: String
        let reach: String
        let refusal: RemoteAccess.Refusal
    }

    var body: some View {
        ConnectivityPage(title: "MCP server", resource: resource) { value in
            Section {
                PageHeader(
                    title: String(localized: "Connect an assistant"),
                    detail: String(localized: """
                    Assistants such as Claude, ChatGPT or Codex connect to Omnesis at one of these addresses. Those on the \
                    gateway’s own computer always can.
                    """)
                )
            }
            Section("Away from home") {
                if value.awayMcp.isEmpty {
                    GatewaySettingsNote(text: String(localized: "No address away from home is set up yet."))
                }
                ForEach(value.awayMcp) { row in away(row, value) }
            }
            .groupedRows()
            home(value)
        }
    }

    private func home(_ value: Connectivity) -> some View {
        let offered = value.homeMcp?.available == true && value.homeMcp?.reach == "off"
        return Section {
            if let row = value.homeMcp {
                picker(row, value)
                if row.available != true {
                    GatewaySettingsNote(text: String(localized:
                        "This gateway found no address of its own on your home network. Check that its computer is connected to it."))
                } else if offered, let docs = URL(string: "https://omnesis.dev/docs/connect#home-network") {
                    Link("Home network in the docs", destination: docs)
                }
                endpoints(row)
            } else {
                GatewaySettingsNote(text: String(localized:
                    "This gateway listens on its own computer only, so other computers can't reach it."))
            }
        } header: {
            Text(String(localized: "At home"))
        } footer: {
            if offered { Text(warnings.joined(separator: " ")) }
        }
        .groupedRows()
    }

    private var warnings: [String] {
        [
            String(localized:
                "If you allow it, any device on your network can reach the sign-in page, and you still approve each assistant."),
            String(localized: "The assistant’s computer has to trust this gateway’s certificate."),
            String(localized: "Hosted apps such as ChatGPT can't use it."),
        ]
    }

    @ViewBuilder
    private func away(_ row: RemoteAccess.McpAddress, _ value: Connectivity) -> some View {
        picker(row, value)
        endpoints(row)
        if row.reach == "public", row.id == "host" || row.id == "tailnet" {
            GatewaySettingsNote(text: String(localized: "Only the MCP server goes on the Internet, through Tailscale Funnel."))
        }
        if row.opening == true {
            GatewaySettingsNote(text: String(localized:
                "Tailscale hasn't opened it yet: see what it needs on the page for this gateway's own Tailscale device."))
        }
        if row.reach != "off", row.namesPort {
            GatewaySettingsNote(text: String(localized:
                "Some agents, such as ChatGPT, connect only on port 443 and may not reach it."))
        }
        if let refused, refused.id == row.id, row.reach != refused.reach {
            HostCommandRows(reason: refused.refusal.reason, command: refused.refusal.command)
        }
    }

    @ViewBuilder
    private func endpoints(_ row: RemoteAccess.McpAddress) -> some View {
        if row.reach != "off" { ForEach(row.endpoints, id: \.self) { GatewaySettingsCopyRow(text: $0) } }
    }

    private func picker(_ row: RemoteAccess.McpAddress, _ value: Connectivity) -> some View {
        Menu {
            Picker(row.title, selection: Binding(get: { row.reach }, set: { choose($0, row, value) })) {
                ForEach(row.choices ?? [row.reach], id: \.self) { Text(row.name(ofReach: $0)).tag($0) }
            }
        } label: {
            // A long answer goes under the title, on the same edge.
            HStack(spacing: Theme.Spacing.sm) {
                GroupedRow(title: row.title, value: row.name(ofReach: row.reach), valueColor: Theme.accent)
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(Theme.accent).accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .disabled(resource.busy != nil || (row.id == "home" && row.available != true && row.reach == "off"))
    }

    private func choose(_ reach: String, _ row: RemoteAccess.McpAddress, _ value: Connectivity) {
        guard reach != row.reach, let admin = store.admin else { return }
        refused = nil
        Task {
            await resource.perform("mcp") {
                var next = value
                next.remote = try await admin.setMcpReach(address: row.id, reach: reach, stepUp: StepUpSystemBrowser.confirm)
                if let refusal = next.remote.mcpRefusal { refused = Refused(id: row.id, reach: reach, refusal: refusal) }
                return next
            }
        }
    }
}

/// What to run on the gateway's computer when Omnesis may not run it itself.
@available(iOS 17.0, *)
struct HostCommandRows: View {
    let reason: String?
    let command: String?

    var body: some View {
        if let reason { GatewaySettingsNote(text: reason, symbol: "exclamationmark.triangle.fill", tint: Theme.warning) }
        if let command {
            GatewaySettingsNote(text: String(localized: "Run this on the gateway's computer. This page updates once it is done."))
            GatewaySettingsCopyRow(text: command)
        }
    }
}

/// The owner's own https address in front of the gateway, checked before it is used.
@available(iOS 17.0, *)
struct OwnAddressView: View {
    let resource: GatewaySettingsResource<Connectivity>
    @Environment(AppStore.self) private var store
    @State private var address = ""
    @State private var check: AddressCheck?
    @State private var checking = false
    @State private var checkError: Error?
    @State private var confirmingRemoval = false

    init(resource: GatewaySettingsResource<Connectivity>, check: AddressCheck? = nil) {
        self.resource = resource
        _check = State(initialValue: check)
        _address = State(initialValue: check?.url ?? resource.value?.ownAddress ?? "")
    }

    var body: some View {
        ConnectivityPage(title: "Your own domain", resource: resource) { value in
            if value.remote.publicBaseUrl?.setByEnvironment == true {
                Section {
                    GatewaySettingsNote(text: String(localized:
                        """
                        This gateway's public address, \(value.remote.publicBaseUrl?.configured ?? ""), is set by \
                        OMNESIS_PUBLIC_BASE_URL in its environment, so it can't be changed here.
                        """))
                }
                .groupedRows()
            } else {
                entry(value)
                if let checkError { GatewaySettingsFailureRow(error: checkError) }
                if let check { result(check, value) }
                if let own = value.ownAddress { removal(own) }
            }
        }
    }

    private func entry(_ value: Connectivity) -> some View {
        Section {
            TextField("https://omnesis.example.org", text: $address)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .onChange(of: address) { _, typed in
                    if typed != check?.url { check = nil }
                }
            Button(checking ? "Checking…" : "Check it") { run() }
                .disabled(checking || resource.busy != nil || address.trimmingCharacters(in: .whitespaces).isEmpty)
        } header: {
            Text(String(localized: "The address you publish this gateway at"))
        } footer: {
            Text(String(localized: "An https address you run in front of this gateway. Omnesis checks that it works before saving it."))
        }
        .groupedRows()
    }

    private func result(_ check: AddressCheck, _ value: Connectivity) -> some View {
        Section {
            ForEach(check.steps ?? []) { step in
                GatewaySettingsNote(
                    text: [name(step.id), step.detail].compactMap(\.self).joined(separator: ": "),
                    symbol: step.ok ? "checkmark.circle.fill" : "xmark.circle.fill",
                    tint: step.ok ? Theme.success : Theme.danger
                )
            }
            if check.ok {
                if value.ownAddress == check.url {
                    GatewaySettingsNote(
                        text: String(localized: "This gateway uses this address."), symbol: "checkmark.circle.fill", tint: Theme.success
                    )
                } else {
                    Button("Use this address") { save(check.url) }.disabled(resource.busy != nil)
                }
            }
        } header: {
            Text(String(localized: "Checks"))
        } footer: {
            Text(String(localized: """
            This check runs inside your network, so it can't tell whether the address is reachable from outside. \
            Try it from a phone on mobile data.
            """))
        }
        .groupedRows()
    }

    private func removal(_ own: String) -> some View {
        Section {
            Button("Stop using this address", role: .destructive) { confirmingRemoval = true }
                .disabled(resource.busy != nil)
                .confirmationDialog("Stop using this address?", isPresented: $confirmingRemoval, titleVisibility: .visible) {
                    Button("Stop using it", role: .destructive) { save(nil) }
                } message: {
                    Text(PhoneRoute(store.pairing?.url).uses(own)
                        ? PhoneRouteWarning.text
                        : String(localized: "New devices and agents are no longer given \(own)."))
                }
        }
        .groupedRows()
    }

    private func name(_ step: String) -> String {
        switch step {
        case "resolves": String(localized: "Name")
        case "certificate": String(localized: "Certificate")
        case "answers": String(localized: "This gateway")
        default: step
        }
    }

    private func run() {
        guard let admin = store.admin else { return }
        let typed = address.trimmingCharacters(in: .whitespaces)
        checking = true
        checkError = nil
        check = nil
        Task {
            defer { checking = false }
            do {
                let found = try await admin.checkAddress(typed)
                if address.trimmingCharacters(in: .whitespaces) == typed {
                    check = found
                    address = found.url
                }
            } catch { checkError = error }
        }
    }

    private func save(_ url: String?) {
        guard let admin = store.admin else { return }
        Task {
            let saved = await resource.perform("address") {
                try await admin.setOwnAddress(url)
                return try await Connectivity.read(admin, host: resource.value?.host)
            }
            if saved, url == nil {
                address = ""
                check = nil
            }
        }
    }
}
#endif
