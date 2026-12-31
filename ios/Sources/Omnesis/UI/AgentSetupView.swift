// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How one agent is set up with the chosen address: what to run or paste on its computer, in order, or why it
/// cannot use the address.
@available(iOS 17.0, *)
struct AgentSetupView: View {
    let model: AgentConnectModel
    let agentId: String
    var previewLogo: UIImage?
    let review: (String) -> Void
    @State private var pairing = AgentPairingState()
    @State private var alternative = 0
    @State private var certificate: AgentSharedFile?
    @State private var certificateProblem: String?

    init(
        model: AgentConnectModel,
        agentId: String,
        previewLogo: UIImage? = nil,
        previewPairing: AgentPairingState = .init(),
        review: @escaping (String) -> Void
    ) {
        self.model = model
        self.agentId = agentId
        self.previewLogo = previewLogo
        self.review = review
        _pairing = State(initialValue: previewPairing)
    }

    private var harnessAddresses: [AgentHarnessAddress] {
        guard let guide = model.guide, let address = model.address else { return [] }
        return guide.harnessAddresses(at: model.location, address: address)
    }

    private var setup: AgentSetup? {
        guard let guide = model.guide, let address = model.address else { return nil }
        let addresses = harnessAddresses
        let setups = guide.setups(
            at: model.location,
            address: address,
            harness: addresses.first { $0.gatewayUrl == pairing.gatewayUrl } ?? addresses.first,
            pairingCode: pairing.pending?.pairingCode
        )
        return setups.first { $0.id == agentId }
    }

    var body: some View {
        Form {
            if let setup { page(setup) } else {
                Section {
                    AccessProblemRow(text: String(localized: "This address is no longer offered. Go back and pick another."))
                }
                .groupedRows()
            }
        }
        .groupedPage()
        .navigationTitle(String(localized: "Set up the agent"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $certificate) { AgentShareSheet(file: $0.url) }
        .task(id: setup?.pairs) {
            guard setup?.pairs == true, !pairing.loaded else { return }
            pairing.devices = await model.reconnectableDevices(harness: agentId)
            pairing.loaded = true
        }
    }

    @ViewBuilder private func page(_ setup: AgentSetup) -> some View {
        AgentArrivalCard(arrival: model.arrival, review: review)
        Section {
            PageHeader(title: "", detail: setup.reach) {
                HStack(spacing: Theme.Spacing.md) {
                    AgentSetupLogo(name: setup.name, preview: previewLogo, size: 32)
                    Text(verbatim: setup.name)
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                }
            }
        }
        if let block = setup.block {
            blocked(block.text(name: setup.name))
        } else {
            if let tailscale = setup.tailscale {
                Section { GatewaySettingsNote(text: tailscale, symbol: "network", tint: Theme.textSecondary) }.groupedRows()
            }
            if let trust = setup.trust { trustStep(trust, name: setup.name) }
            if setup.pairs { AgentPairingSection(model: model, name: setup.name, addresses: harnessAddresses, state: $pairing) }
            commands(setup)
            if let headless = setup.headless { headlessStep(headless) }
        }
        Section {
            Link(destination: setup.docs) { Label(String(localized: "\(setup.name) setup in the docs"), systemImage: "arrow.up.right") }
        }
        .groupedRows()
    }

    private func commands(_ setup: AgentSetup) -> some View {
        Section {
            if setup.commands.isEmpty, let address = model.address {
                AgentCopyBox(value: address.resource, title: String(localized: "MCP server address"))
            } else if setup.alternatives, setup.commands.count > 1 {
                ForEach(Array(setup.commands.enumerated()), id: \.offset) { index, command in
                    GroupedChoice(selected: index == alternative) { alternative = index } label: { GroupedRow(title: command.title) }
                }
                AgentCopyBox(value: setup.commands[min(alternative, setup.commands.count - 1)].value)
            } else {
                ForEach(setup.commands) { AgentCopyBox(value: $0.value, title: $0.title) }
            }
        } header: {
            Text(String(localized: "Connect \(setup.name)"))
        } footer: {
            if let text = setup.note { Text(text) }
        }
        .groupedRows()
    }

    private func headlessStep(_ headless: AgentSetup.Headless) -> some View {
        Section {
            GroupedDisclosure {
                note(headless.note)
                if let command = headless.command { AgentCopyBox(value: command, title: String(localized: "Sign in without a browser")) }
            } label: {
                Text(String(localized: "No browser on this machine?"))
            }
        }
        .groupedRows()
    }

    private func trustStep(_ trust: AgentTrustStep, name: String) -> some View {
        Section {
            if let file = trust.savedAs {
                Button { Task { await shareCertificate(file) } } label: {
                    Label(String(localized: "Share the certificate"), systemImage: "square.and.arrow.up")
                }
                .joinedBelow(certificateProblem != nil)
                AccessProblemRow(text: certificateProblem).joinedAbove()
                note(String(localized: "Save it in your home folder as \(file) on the computer \(name) runs on, then:"))
            }
            AgentCopyBox(value: trust.command)
            Link(String(localized: "Trusting the gateway's certificate"), destination: agentDocs("trust-certificate"))
        } header: {
            Text(String(localized: "Trust this gateway's certificate first"))
        } footer: {
            VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
                Text(String(localized: "Ensure \(trust.variable) is set where \(name) runs."))
                if trust.isAuthority {
                    Text(String(localized: """
                    This is the mkcert authority of this gateway's computer: a computer that trusts it also trusts every other \
                    certificate made with it there, so keep it to computers you own.
                    """))
                }
            }
        }
        .groupedRows()
    }

    private func blocked(_ text: AgentBlockText) -> some View {
        Section {
            GatewaySettingsNote(text: text.title, symbol: "exclamationmark.triangle.fill", tint: Theme.warning).joinedBelow(true)
            note([text.detail, text.remedy].filter { !$0.isEmpty }.joined(separator: "\n\n")).joinedAbove()
            switch text.fix {
            case .connectivity: AgentConnectivityLink()
            case .account:
                NavigationLink(value: SettingsDestination.omnesisAccount) {
                    Text(String(localized: "Omnesis account")).foregroundStyle(Theme.accent)
                }
            case nil: EmptyView()
            }
        }
        .groupedRows()
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func shareCertificate(_ name: String) async {
        certificateProblem = nil
        do {
            certificate = try await AgentSharedFile(url: model.certificateFile(named: name))
        } catch {
            certificateProblem = accessActionFailure(error, fallback: String(localized: "The certificate could not be read."))
        }
    }
}

struct AgentSharedFile: Identifiable {
    let url: URL
    var id: URL {
        url
    }
}

@available(iOS 17.0, *)
private struct AgentShareSheet: UIViewControllerRepresentable {
    let file: URL

    func makeUIViewController(context _: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [file], applicationActivities: nil)
    }

    func updateUIViewController(_: UIActivityViewController, context _: Context) {}
}

/// The one-time code a managed integration's machine is paired with, and the choice it is made for.
struct AgentPairingState {
    enum Target: Equatable {
        case device(String)
        /// A machine that is not connected yet.
        case another
    }

    var loaded = false
    var devices: [DeviceRecord] = []
    var target: Target?
    /// The address picked for the machine; nil takes the first.
    var gatewayUrl: String?
    var pending: PendingPairing?
    var busy = false
    var problem: String?

    /// Reconnecting replaces a machine's credentials wherever the command runs, so it is always the owner's choice.
    var isChosen: Bool {
        loaded && (devices.isEmpty || target != nil)
    }

    var device: DeviceRecord? {
        guard case .device(let id) = target else { return nil }
        return devices.first { $0.id == id }
    }

    /// A code does what it was made for, so another choice starts over.
    mutating func choose(_ next: Target) {
        guard next != target else { return }
        target = next
        pending = nil
        problem = nil
    }
}

@available(iOS 17.0, *)
struct AgentPairingSection: View {
    let model: AgentConnectModel
    let name: String
    let addresses: [AgentHarnessAddress]
    @Binding var state: AgentPairingState

    var body: some View {
        if addresses.count > 1 {
            Section(String(localized: "Address the agent machine connects to")) {
                ForEach(addresses) { address in
                    GroupedChoice(selected: address.gatewayUrl == (state.gatewayUrl ?? addresses.first?.gatewayUrl)) {
                        state.gatewayUrl = address.gatewayUrl
                    } label: {
                        GroupedRow(
                            title: address.gatewayUrl,
                            caption: address.direct
                                ? String(localized: "direct to the gateway (recommended)")
                                : String(localized: "public address through a proxy, for machines outside your network")
                        )
                    }
                }
            }
            .groupedRows()
            .disabled(state.busy)
        }
        if !state.devices.isEmpty { reconnectChoice }
        code
    }

    private var reconnectChoice: some View {
        Section {
            ForEach(state.devices) { device in
                GroupedChoice(selected: state.target == .device(device.id)) { state.choose(.device(device.id)) } label: {
                    GroupedRow(
                        title: String(localized: "Reconnect \(device.name)"),
                        caption: status(device) + "\n" + String(localized: """
                        Same device, new credentials: its watches and history stay, and its old credentials stop working. \
                        Run the command on that machine, or on the machine replacing it.
                        """)
                    )
                }
            }
            GroupedChoice(selected: state.target == .another) { state.choose(.another) } label: {
                GroupedRow(
                    title: String(localized: "Connect another machine"),
                    caption: String(localized: "A separate agent device, for a machine that is not connected yet.")
                )
            }
        } header: {
            Text(String(localized: "\(name) is already connected to this gateway. What is this code for?"))
        }
        .groupedRows()
        .disabled(state.busy)
    }

    private var code: some View {
        Section {
            if let pending = state.pending {
                HStack {
                    Text(verbatim: pending.pairingCode)
                        .font(Theme.monospace(size: 20))
                        .foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                    Spacer(minLength: Theme.Spacing.md)
                    ExpiryCountdown(expiresAt: pending.expiresAt)
                }
            } else {
                Button(buttonTitle) { Task { await create() } }
                    .disabled(!state.isChosen || state.busy)
                    .joinedBelow(state.problem != nil)
            }
            AccessProblemRow(text: state.problem).joinedAbove()
        } header: {
            Text(String(localized: "Pairing code"))
        } footer: {
            Text(state.pending == nil ? hint : String(localized: "It is in the commands below, and works once."))
        }
        .groupedRows()
    }

    private var buttonTitle: String {
        if state.busy { return String(localized: "Creating…") }
        return state.device.map { String(localized: "Create a code for \($0.name)") } ?? String(localized: "Create a pairing code")
    }

    private var hint: String {
        if !state.loaded { return String(localized: "Checking for connected devices…") }
        return state.isChosen
            ? String(localized: "The command asks for one. Create it here and it is filled in.")
            : String(localized: "Choose what the code is for first.")
    }

    private func status(_ device: DeviceRecord) -> String {
        if device.isRevoked { return String(localized: "revoked") }
        return device.online == true ? String(localized: "connected now") : String(localized: "offline")
    }

    private func create() async {
        guard !state.busy else { return }
        state.busy = true
        state.problem = nil
        defer { state.busy = false }
        do {
            state.pending = try await model.createPairingCode(repairing: state.device)
        } catch {
            state.problem = accessActionFailure(error, fallback: String(localized: "The pairing code could not be created."))
        }
    }
}
#endif
