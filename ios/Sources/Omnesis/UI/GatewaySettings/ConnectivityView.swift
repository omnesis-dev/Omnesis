// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How devices and agents reach the gateway, at home and away.
@available(iOS 17.0, *)
struct ConnectivityView: View {
    @Environment(AppStore.self) private var store
    @State private var resource: GatewaySettingsResource<Connectivity>

    init(resource: GatewaySettingsResource<Connectivity>? = nil) {
        _resource = State(initialValue: resource ?? .init())
    }

    var body: some View {
        GatewaySettingsScaffold(
            title: "Connectivity",
            context: "load the remote access settings",
            resource: resource,
            interval: { $0?.inTransition == true ? .seconds(2) : .seconds(15) },
            read: { [resource] admin in try await Connectivity.read(admin, host: resource.value?.host) },
            content: sections
        )
    }

    @ViewBuilder
    private func sections(_ value: Connectivity) -> some View {
        ways(value)
        if value.tailscale?.enabled == true, value.relayOn { priority(value) }
        Section {
            NavigationLink { McpAddressesView(resource: resource) } label: {
                WayRow(title: "MCP server", detail: mcpDetail(value), on: mcpOn(value))
            }
        } header: {
            Text(String(localized: "Assistants"))
        } footer: {
            Text(String(localized: "Agents like Claude Code, Codex or ChatGPT connect to an MCP address."))
        }
        .groupedRows()
        NewDevicesSection(value: value, resource: resource)
        if let host = value.host, host.state != "unsupported", host.servesGateway != true {
            Section("Advanced") { hostRow(host) }.groupedRows()
        }
    }

    private func hostRow(_ host: HostTailscale) -> some View {
        NavigationLink { HostTailscaleView(resource: resource) } label: {
            WayRow(title: "Tailscale on the gateway's computer", detail: host.summary, on: host.servesGateway == true)
        }
    }

    private func ways(_ value: Connectivity) -> some View {
        Section {
            NavigationLink(value: SettingsDestination.omnesisAccount) {
                WayRow(title: "Omnesis relay", detail: relayDetail(value), on: value.relayOn)
            }
            if value.tailscale != nil {
                NavigationLink { TailscaleDeviceView(resource: resource) } label: {
                    WayRow(
                        title: "This gateway's own Tailscale device",
                        detail: value.tailscale?.summary ?? "",
                        on: value.tailscale?.enabled == true
                    )
                }
            }
            if let host = value.host, host.servesGateway == true { hostRow(host) }
            NavigationLink { OwnAddressView(resource: resource) } label: {
                WayRow(
                    title: "Your own domain or reverse proxy",
                    detail: value.ownAddress ?? String(localized: "None."),
                    on: value.ownAddress != nil
                )
            }
        } header: {
            Text(String(localized: "Away from home"))
        } footer: {
            Text(String(localized: "At home your devices always connect directly, over your home network. These work side by side."))
        }
        .groupedRows()
    }

    private func priority(_ value: Connectivity) -> some View {
        Section {
            Picker("Network priority", selection: Binding(
                get: { value.remote.first ?? "" },
                set: { way in
                    change { admin in
                        var next = value
                        next.remote = try await admin.setFirstWay(way)
                        return next
                    }
                }
            )) {
                Text(verbatim: "Tailscale").tag("tailscale")
                Text(String(localized: "Omnesis relay")).tag("relay")
            }
            .disabled(resource.busy != nil)
        } footer: {
            Text(value.remote.first == "relay"
                ? "A device that pairs gets the relay address, which works on every device with nothing to install."
                : "A device that pairs gets the Tailscale address, which keeps its traffic on your Tailscale network.")
        }
        .groupedRows()
    }

    private func relayDetail(_ value: Connectivity) -> String {
        guard let relay = value.relay else { return String(localized: "Couldn't check.") }
        guard relay.phase.established else { return String(localized: "Needs an Omnesis account.") }
        return value.relayOn ? relay.hostname ?? String(localized: "On") : String(localized: "Off")
    }

    private func mcpOn(_ value: Connectivity) -> Bool {
        (value.awayMcp + [value.homeMcp].compactMap(\.self)).contains { $0.reach != "off" }
    }

    private func mcpDetail(_ value: Connectivity) -> String {
        let on = ([value.homeMcp].compactMap(\.self) + value.awayMcp).filter { $0.reach != "off" }
        return on.isEmpty
            ? String(localized: "The gateway's computer only")
            : on.map(\.title).joined(separator: ", ")
    }

    private func change(_ action: @escaping (AdminClient) async throws -> Connectivity) {
        guard let admin = store.admin else { return }
        Task { await resource.perform("first") { try await action(admin) } }
    }
}

@available(iOS 17.0, *)
private struct WayRow: View {
    let title: LocalizedStringKey
    let detail: String
    let on: Bool

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(Theme.textPrimary)
                Text(detail).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Circle().fill(on ? Theme.success : Theme.textMuted).frame(width: 8, height: 8).accessibilityHidden(true)
        }
    }
}

/// What happens when a new device asks to join, over every way it can ask.
@available(iOS 17.0, *)
private struct NewDevicesSection: View {
    let value: Connectivity
    let resource: GatewaySettingsResource<Connectivity>
    @Environment(AppStore.self) private var store

    var body: some View {
        if let answer = value.policy.answer {
            Section {
                Picker("New devices", selection: Binding(get: { answer }, set: choose)) {
                    ForEach(value.policy.choices + (answer == .split ? [.split] : []), id: \.self) { Text($0.title).tag($0) }
                }
                .disabled(resource.busy != nil || value.relay?.incidentHold != nil)
                if value.relay?.incidentHold != nil {
                    GatewaySettingsNote(
                        text: String(localized:
                            """
                            Every new device waits for your approval until the certificate problem on the Omnesis \
                            account page is dealt with.
                            """),
                        symbol: "exclamationmark.triangle.fill",
                        tint: Theme.danger
                    )
                }
            } header: {
                Text(String(localized: "When a new device asks to join"))
            } footer: {
                Text(answer.explanation)
            }
            .groupedRows()
        }
    }

    private func choose(_ next: NewDevicePolicy.Answer) {
        guard next != .split, next != value.policy.answer, let admin = store.admin else { return }
        Task {
            await resource.perform("devices") {
                try await admin.setNewDevicePolicy(next.rawValue, stepUp: StepUpSystemBrowser.confirm)
                return try await Connectivity.read(admin, host: value.host)
            }
        }
    }
}

extension NewDevicePolicy.Answer {
    var title: String {
        switch self {
        case .ask: String(localized: "Ask me first")
        case .automatic: String(localized: "My devices join automatically")
        case .code: String(localized: "Pairing code only")
        case .split: String(localized: "Different for each way")
        }
    }

    var explanation: String {
        switch self {
        case .ask: String(localized: "You approve each one in Devices.")
        case .automatic: String(localized: "A device signed in as you joins at once, and you get a notification.")
        case .code: String(localized: "New devices need a code from Devices.")
        case .split: String(localized:
                """
                Devices signing in with your account and devices on your Tailscale network are treated \
                differently. Choose one answer for both.
                """)
        }
    }
}

extension RemoteAccess.McpAddress {
    var title: String {
        switch id {
        case "home": String(localized: "Your home network")
        case "relay": String(localized: "Omnesis relay")
        case "tailnet": String(localized: "This gateway's own Tailscale device")
        case "host": String(localized: "Tailscale on the gateway's computer")
        case "domain": String(localized: "Your own domain or reverse proxy")
        default: id
        }
    }

    func name(ofReach reach: String) -> String {
        switch reach {
        case "off": String(localized: "Off")
        case "private": String(localized: "Your Tailscale network")
        // The relay is reachable from the Internet anyway, so it is simply on.
        case "public" where id != "relay": String(localized: "Your Tailscale network and the Internet")
        case "on" where id == "home": String(localized: "Agents may sign in")
        case "on", "public": String(localized: "On")
        default: reach
        }
    }
}

extension HostTailscale {
    var summary: String {
        switch state {
        case "available": servesGateway == true ? url ?? "" : String(localized: "Not serving this gateway.")
        case "missing": String(localized: "Not installed on this computer.")
        case "stopped": String(localized: "Installed, but not running or not signed in.")
        default: String(localized: "Couldn't check.")
        }
    }
}

extension TailscaleDevice {
    var summary: String {
        switch phase {
        case .off: String(localized: "Off")
        case .starting, .restarting: String(localized: "Starting…")
        case .needsSignIn: String(localized: "Waiting for you to sign in to Tailscale.")
        case .needsApproval: String(localized: "Waiting for approval in your Tailscale admin console.")
        case .connected: node?.dnsName ?? deviceName ?? String(localized: "Connected")
        case .unavailable, .stopped: String(localized: "Needs attention on its page.")
        }
    }
}

/// A page of one way in: its sections, and the reads that follow a change on Tailscale's side.
@available(iOS 17.0, *)
struct ConnectivityPage<Content: View>: View {
    let title: LocalizedStringKey
    let resource: GatewaySettingsResource<Connectivity>
    @ViewBuilder let content: (Connectivity) -> Content
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Form {
            if let error = resource.loadError { GatewaySettingsStaleNotice(error: error) { Task { await load() } } }
            if let failure = resource.failure { GatewaySettingsFailureRow(error: failure) }
            if let value = resource.value { content(value) }
        }
        .groupedPage()
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: scenePhase) {
            guard scenePhase == .active, !resource.frozen else { return }
            await load()
            while !Task.isCancelled {
                try? await Task.sleep(for: resource.value?.inTransition == true ? .seconds(2) : .seconds(10))
                if !Task.isCancelled { await load() }
            }
        }
    }

    private func load() async {
        guard let admin = store.admin else { return }
        await resource.load { try await Connectivity.read(admin, host: resource.value?.host) }
    }
}

/// Why this phone may lose the gateway, said before the change that would do it.
@available(iOS 17.0, *)
enum PhoneRouteWarning {
    static var text: String {
        String(localized:
            """
            This phone reaches the gateway at that address, so it may lose it as soon as you confirm. To keep \
            using it here, pair this phone again at another of the gateway's addresses first.
            """)
    }
}
#endif
