// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Tailscale app already on the gateway's computer, serving the gateway.
@available(iOS 17.0, *)
struct HostTailscaleView: View {
    let resource: GatewaySettingsResource<Connectivity>
    @Environment(AppStore.self) private var store
    /// Nil until the owner chooses, so the switch follows what Tailscale does.
    @State private var wantPublic: Bool?
    @State private var refused: HostTailscaleResult?
    @State private var confirming: Change?

    private enum Change: Identifiable {
        case stop, leaveInternet

        var id: Self {
            self
        }
    }

    init(resource: GatewaySettingsResource<Connectivity>, refused: HostTailscaleResult? = nil) {
        self.resource = resource
        _refused = State(initialValue: refused)
    }

    var body: some View {
        ConnectivityPage(title: "Tailscale on the gateway's computer", resource: resource) { value in
            if let host = value.host {
                if host.available { serving(host, value) } else { absent(host) }
            } else {
                Section { GatewaySettingsNote(text: String(localized: "Couldn't check.")) }.listRowBackground(Theme.bgSecondary)
            }
            Section {
                Button(resource.busy == "check" ? "Checking…" : "Check again") { check() }.disabled(resource.busy != nil)
            }
            .listRowBackground(Theme.bgSecondary)
        }
        .confirmationDialog(
            confirming == .stop ? "Stop serving this gateway?" : "Take it off the Internet?",
            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
            titleVisibility: .visible,
            presenting: confirming
        ) { change in
            Button(change == .stop ? "Stop serving" : "Take it off the Internet", role: .destructive) {
                if change == .stop { stop() } else { publish(false) }
            }
        } message: { change in
            Text(consequence(change))
        }
    }

    private func absent(_ host: HostTailscale) -> some View {
        Section {
            GatewaySettingsNote(text: host.reason ?? host.summary)
            if host.state == "missing", let link = URL(string: "https://tailscale.com/download") {
                Link("Install Tailscale", destination: link)
            }
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func serving(_ host: HostTailscale, _ value: Connectivity) -> some View {
        let served = host.servesGateway == true
        let onInternet = host.publicGateway == true
        let wanted = wantPublic ?? onInternet
        return Section {
            if served, let url = host.url {
                GatewaySettingsNote(text: scope(host), symbol: "checkmark.circle.fill", tint: Theme.success)
                GatewaySettingsCopyRow(text: url)
            } else if let blocked = host.blocked {
                GatewaySettingsNote(text: blocked, symbol: "exclamationmark.triangle.fill", tint: Theme.warning)
            } else {
                GatewaySettingsNote(text: String(localized:
                    """
                    Omnesis runs the Tailscale command for you: it serves this gateway on your Tailscale network, \
                    and on the Internet too if you choose it.
                    """))
            }
            if let port = host.port, port != 443 {
                GatewaySettingsNote(text: String(localized:
                    """
                    Another app uses the usual address, so this gateway uses port \(String(port)). Some agents, \
                    such as ChatGPT, connect only on port 443 and may not reach it.
                    """))
            }
            if host.blocked == nil {
                Toggle("Also reachable from the Internet", isOn: Binding(get: { wanted }, set: { wantPublic = $0 }))
                    .tint(Theme.accent)
                    .disabled(resource.busy != nil)
                if !served || wanted != onInternet {
                    Button(onInternet && !wanted ? "Take it off the Internet" : "Set it up for me") {
                        if onInternet, !wanted { confirming = .leaveInternet } else { publish(wanted) }
                    }
                    .disabled(resource.busy != nil)
                }
            }
            if served {
                Button("Stop serving this gateway", role: .destructive) { confirming = .stop }.disabled(resource.busy != nil)
            }
            if let refused, !refused.ok { HostCommandRows(reason: refused.reason, command: refused.command) }
        } footer: {
            Text(String(localized: """
            For the portal and devices without Tailscale (Tailscale Funnel). Your MCP server has its own choice: \
            agents such as ChatGPT can reach it from the Internet while everything else stays on your Tailscale \
            network.
            """))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func scope(_ host: HostTailscale) -> String {
        if host.publicGateway == true {
            return String(localized: "Serving this gateway on your Tailscale network and to the Internet.")
        }
        return host.publicMcp == true
            ? String(localized: "Serving this gateway on your Tailscale network. Only its MCP server is on the Internet.")
            : String(localized: "Serving this gateway to your Tailscale devices only.")
    }

    private func consequence(_ change: Change) -> String {
        let host = resource.value?.host
        let loss = change == .stop
            ? String(localized: "Your devices and agents that use \(host?.url ?? "") lose access. You can set it up again here.")
            : String(localized:
                """
                The portal and devices without Tailscale will no longer reach this gateway from the Internet. \
                Your devices on your Tailscale network still will.
                """)
        return PhoneRoute(store.pairing?.url).uses(host?.url) ? "\(loss) \(PhoneRouteWarning.text)" : loss
    }

    private func check() {
        guard let admin = store.admin else { return }
        Task {
            await resource.perform("check") {
                let next = try await Connectivity.read(admin)
                if next.host?.servesGateway == true { refused = nil }
                return next
            }
        }
    }

    private func publish(_ open: Bool) {
        change("publish") { admin, _ in try await admin.publishHostTailscale(public: open, stepUp: StepUpSystemBrowser.confirm) }
    }

    private func stop() {
        change("stop") { admin, known in try await Connectivity.stopHost(admin, known: known) }
    }

    /// Runs a change, then reads what Tailscale does now; a refusal shows the command to run instead.
    private func change(_ name: String, _ action: @escaping (AdminClient, Connectivity) async throws -> HostTailscaleResult) {
        guard let admin = store.admin, let known = resource.value else { return }
        refused = nil
        Task {
            await resource.perform(name) {
                let result = try await action(admin, known)
                if result.ok { wantPublic = nil } else { refused = result }
                return try await Connectivity.read(admin)
            }
        }
    }
}

/// The gateway as a device of its own on the owner's Tailscale network.
@available(iOS 17.0, *)
struct TailscaleDeviceView: View {
    let resource: GatewaySettingsResource<Connectivity>
    @Environment(AppStore.self) private var store
    @State private var name = ""
    @State private var confirming: Change?

    private enum Change: Identifiable {
        case turnOff, signOut, rename

        var id: Self {
            self
        }
    }

    var body: some View {
        ConnectivityPage(title: "Tailscale", resource: resource) { value in
            if let device = value.tailscale {
                status(device)
                if device.enabled {
                    address(device)
                    publicAddress(device)
                    rename(device)
                    leaving(device)
                }
            }
        }
        .onAppear { name = resource.value?.tailscale?.deviceName ?? "" }
        .onChange(of: resource.value?.tailscale?.deviceName) { old, new in
            // A name being typed stays; one that was only shown follows the gateway.
            if name == old ?? "" { name = new ?? "" }
        }
        .confirmationDialog(
            title,
            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
            titleVisibility: .visible,
            presenting: confirming
        ) { change in
            switch change {
            case .turnOff: Button("Turn off", role: .destructive) { send(.enable(false)) }
            case .signOut: Button("Sign out", role: .destructive) { send(.signOut) }
            case .rename: Button("Change the name") { send(.name(typedName)) }
            }
        } message: { change in
            Text(consequence(change))
        }
    }

    private var typedName: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var title: LocalizedStringKey {
        switch confirming {
        case .signOut: "Sign out of Tailscale?"
        case .rename: "Change the name?"
        default: "Turn off Tailscale?"
        }
    }

    private func consequence(_ change: Change) -> String {
        let loss = switch change {
        case .turnOff: String(localized:
                """
                Devices that use this gateway's Tailscale address lose access, and its public address for your \
                MCP server closes. Your settings are kept, so you can turn it back on later.
                """)
        case .signOut: String(localized:
                """
                This gateway leaves your Tailscale network until you sign in again. Devices that reach it at its \
                Tailscale address lose access meanwhile, and its public address closes.
                """)
        case .rename: String(localized: "The name is part of the gateway's address. Devices that use the current address lose access.")
        }
        return usesDevice ? "\(loss) \(PhoneRouteWarning.text)" : loss
    }

    /// Whether this phone reaches the gateway at the device's own address.
    private var usesDevice: Bool {
        let device = resource.value?.tailscale
        let route = PhoneRoute(store.pairing?.url)
        return route.uses(device?.node?.dnsName) || route.uses(device?.url)
    }

    private func status(_ device: TailscaleDevice) -> some View {
        Section {
            switch device.phase {
            case .off:
                GatewaySettingsNote(text: String(localized:
                    """
                    Turn it on to give this gateway its own place in your Tailscale network. You sign in to \
                    Tailscale once; after that, your phone and laptop reach the gateway wherever they are, as \
                    long as Tailscale runs on them.
                    """))
                Button(resource.busy == nil ? "Turn on" : "Turning on…") { send(.enable(true)) }.disabled(resource.busy != nil)
            case .starting:
                waiting(String(localized: "Connecting this gateway to Tailscale. This usually takes a few seconds."))
            case .restarting:
                waiting(String(localized: "Tailscale stopped unexpectedly on this gateway. It's starting again by itself."))
            case .needsSignIn:
                GatewaySettingsNote(text: String(localized: "Sign in to Tailscale to add this gateway to your network."))
                if let link = device.signInUrl.flatMap(URL.init(string:)), link.scheme == "https" {
                    Link("Open sign-in page", destination: link)
                    Button("Get a new link") { send(.signIn) }.disabled(resource.busy != nil)
                } else {
                    waiting(String(localized: "Getting a sign-in link…"))
                }
            case .needsApproval:
                GatewaySettingsNote(text: String(localized:
                    """
                    Your Tailscale network requires an administrator to approve new devices. Approve \
                    \"\(device.deviceName ?? "")\" in the Tailscale admin console.
                    """))
                adminConsole
            case .connected:
                GatewaySettingsNote(
                    text: String(localized: "Connected as \(device.node?.dnsName ?? device.deviceName ?? "")"),
                    symbol: "checkmark.circle.fill",
                    tint: Theme.success
                )
            case .stopped:
                GatewaySettingsNote(
                    text: String(localized: """
                    This gateway is no longer connected to your Tailscale network. Sign in again to reconnect it.
                    """),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
                Button("Sign in again") { send(.signIn) }.disabled(resource.busy != nil)
            case .unavailable:
                GatewaySettingsNote(
                    text: device.helper?.reason ?? String(localized: "Tailscale can't start on this gateway."),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.danger
                )
            }
        } footer: {
            Text(String(localized: """
            Reach this gateway from your own devices anywhere, through your Tailscale network. Omnesis joins as \
            its own device; nothing is installed on the gateway's computer.
            """))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func waiting(_ text: String) -> some View {
        HStack(spacing: 12) {
            ProgressView()
            Text(text).font(.footnote)
        }
    }

    @ViewBuilder
    private var adminConsole: some View {
        if let link = URL(string: "https://login.tailscale.com/admin/machines") {
            Link("Open the admin console", destination: link)
        }
    }

    @ViewBuilder
    private func address(_ device: TailscaleDevice) -> some View {
        if device.phase == .connected {
            Section("Address") {
                if let url = device.url { GatewaySettingsCopyRow(text: url) }
                if let owner = device.owner?.login ?? device.owner?.displayName {
                    LabeledContent("Tailscale account", value: owner)
                }
                certificate(device.certificate)
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }

    @ViewBuilder
    private func certificate(_ certificate: TailscaleDevice.Certificate?) -> some View {
        if certificate?.source == "tailscale" {
            GatewaySettingsNote(
                text: String(localized: "Trusted certificate — browsers and apps connect without warnings."),
                symbol: "lock.fill",
                tint: Theme.success
            )
        } else if certificate?.reason == "pending" {
            waiting(String(localized: "Getting a trusted certificate…"))
        } else if let reason = certificate?.reason, reason == "https-disabled" || reason == "magicdns-disabled" {
            GatewaySettingsNote(
                text: reason == "https-disabled"
                    ? String(localized:
                        """
                        HTTPS certificates are turned off in your Tailscale network, so the gateway uses its own \
                        certificate for now. Browsers and apps warn about it until you turn them on.
                        """)
                    : String(localized:
                        """
                        Device names (MagicDNS) are turned off in your Tailscale network, so it can't give the \
                        gateway a trusted certificate. The gateway uses its own certificate for now. Turn on \
                        MagicDNS and HTTPS certificates.
                        """),
                symbol: "exclamationmark.triangle.fill",
                tint: Theme.warning
            )
            if let link = URL(string: "https://login.tailscale.com/admin/dns") {
                Link("Turn on HTTPS certificates", destination: link)
            }
        } else if certificate?.error != nil {
            GatewaySettingsNote(
                text: String(localized:
                    """
                    Couldn't get a trusted certificate from Tailscale. The gateway uses its own certificate for \
                    now and tries again by itself.
                    """),
                symbol: "exclamationmark.triangle.fill",
                tint: Theme.warning
            )
        }
    }

    @ViewBuilder
    private func publicAddress(_ device: TailscaleDevice) -> some View {
        if let open = device.public, open.wanted == true {
            Section {
                switch open.state {
                case "on": if let url = open.url { GatewaySettingsCopyRow(text: url) }
                case "needs-enable":
                    GatewaySettingsNote(text: String(localized: "Allow public access for this gateway in Tailscale first."))
                    if let link = open.enableUrl.flatMap(URL.init(string:)), link.scheme == "https" {
                        Link("Allow in Tailscale", destination: link)
                    }
                case "starting": waiting(String(localized: "Opening…"))
                default:
                    GatewaySettingsNote(text: open.reason
                        ?? String(localized: "Tailscale can't open a public address for this gateway right now."))
                }
            } header: {
                Text(String(localized: "Address for ChatGPT and Claude"))
            } footer: {
                Text(String(localized: "Choose where your MCP server answers on the MCP server page."))
            }
            .listRowBackground(Theme.bgSecondary)
        }
    }

    private func rename(_ device: TailscaleDevice) -> some View {
        Section {
            HStack {
                TextField("Device name", text: $name).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Save") { confirming = .rename }
                    .buttonStyle(.borderless)
                    .disabled(resource.busy != nil || typedName == device.deviceName || !TailscaleDevice.validName(name))
            }
            if typedName.count > 63 {
                GatewaySettingsNote(text: String(localized: "Use 63 characters or fewer."), tint: Theme.danger)
            }
            switch device.node?.naming {
            case "pending": waiting(String(localized: "Renaming to \(device.deviceName ?? "")…"))
            case "taken":
                GatewaySettingsNote(
                    text: String(localized:
                        """
                        Tailscale named it \(device.node?.name ?? "") because \(device.deviceName ?? "") is \
                        already used on your Tailscale network. Remove the other machine in the Tailscale admin \
                        console, then rename this one here.
                        """),
                    symbol: "exclamationmark.triangle.fill",
                    tint: Theme.warning
                )
                adminConsole
            case "renamed":
                GatewaySettingsNote(text: String(localized:
                    "It was renamed in the Tailscale admin console, and Tailscale keeps that name whatever is set here. Rename it there."))
                adminConsole
            default: EmptyView()
            }
        } header: {
            Text(String(localized: "Device name"))
        } footer: {
            Text(String(localized: """
            Your devices see the gateway under this name on Tailscale, and it is part of its address. Changing it \
            changes the address.
            """))
        }
        .listRowBackground(Theme.bgSecondary)
    }

    private func leaving(_ device: TailscaleDevice) -> some View {
        Section {
            if device.phase == .connected {
                Button("Sign out of Tailscale", role: .destructive) { confirming = .signOut }
            }
            Button("Turn off", role: .destructive) { confirming = .turnOff }
        }
        .disabled(resource.busy != nil)
        .listRowBackground(Theme.bgSecondary)
    }

    private func send(_ change: TailscaleDeviceChange) {
        guard let admin = store.admin, let value = resource.value else { return }
        Task {
            await resource.perform("tailscale") {
                var next = value
                next.tailscale = try await admin.changeTailscaleDevice(change, stepUp: StepUpSystemBrowser.confirm)
                return next
            }
        }
    }
}
#endif
