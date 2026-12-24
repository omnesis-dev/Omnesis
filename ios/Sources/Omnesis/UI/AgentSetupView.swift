// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// How one agent is set up with the chosen address: what to run or paste on its computer, in order, or why it
/// cannot use the address.
@available(iOS 17.0, *)
struct AgentSetupView: View {
    @Environment(\.dismiss) private var dismiss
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
        AccessFrame {
            AccessTopBar(title: setup?.name ?? "") { AccessBarButton(String(localized: "Back")) { dismiss() } }
        } content: {
            AccessScroll {
                if let setup {
                    page(setup)
                } else {
                    AccessBanner(message: String(localized: "This address is no longer offered. Go back and pick another."))
                }
            }
        } footer: { EmptyView() }
            .sheet(item: $certificate) { AgentShareSheet(file: $0.url) }
            .task(id: setup?.pairs) {
                guard setup?.pairs == true, !pairing.loaded else { return }
                pairing.devices = await model.reconnectableDevices(harness: agentId)
                pairing.loaded = true
            }
    }

    @ViewBuilder private func page(_ setup: AgentSetup) -> some View {
        AgentArrivalCard(arrival: model.arrival, review: review)
        HStack(spacing: 12) {
            AgentSetupLogo(name: setup.name, preview: previewLogo, size: 32)
            Text(verbatim: setup.name).accessText(.title)
        }
        .padding(.bottom, AccessUI.headerGap)
        if let block = setup.block {
            blocked(block.text(name: setup.name))
        } else {
            VStack(alignment: .leading, spacing: 20) {
                if let reach = setup.reach { note(reach) }
                if let trust = setup.trust { trustStep(trust, name: setup.name) }
                if setup.pairs { AgentPairingSection(model: model, name: setup.name, addresses: harnessAddresses, state: $pairing) }
                if setup.commands.isEmpty, let address = model.address {
                    AgentCopyBox(value: address.resource, title: String(localized: "MCP server address"))
                }
                commands(setup)
                if let text = setup.note { note(text) }
                if let headless = setup.headless { headlessStep(headless) }
            }
        }
        Link(destination: setup.docs) {
            Text(String(localized: "\(setup.name) setup in the docs")).accessText(.rowTitle, color: Theme.accent).frame(minHeight: 44)
        }
        .padding(.top, 12)
    }

    @ViewBuilder private func commands(_ setup: AgentSetup) -> some View {
        if setup.alternatives, setup.commands.count > 1 {
            VStack(spacing: 10) {
                ForEach(Array(setup.commands.enumerated()), id: \.offset) { index, command in
                    AccessOptionCard(title: command.title, selected: index == alternative).onTapGesture { alternative = index }
                }
            }
            AgentCopyBox(value: setup.commands[min(alternative, setup.commands.count - 1)].value)
        } else {
            ForEach(setup.commands) { AgentCopyBox(value: $0.value, title: $0.title) }
        }
    }

    private func headlessStep(_ headless: AgentSetup.Headless) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "No browser on this machine?")).accessText(.cardTitle)
            note(headless.note)
            if let command = headless.command { AgentCopyBox(value: command, title: String(localized: "Sign in without a browser")) }
        }
    }

    private func trustStep(_ trust: AgentTrustStep, name: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "Trust this gateway's certificate first")).accessText(.cardTitle)
            if let file = trust.savedAs {
                note(String(localized: "Save it in your home folder as \(file) on the computer \(name) runs on, then:"))
                Button(String(localized: "Share the certificate")) { Task { await shareCertificate(file) } }
                    .buttonStyle(AccessSecondaryButtonStyle())
                AccessProblemText(text: certificateProblem, top: 0)
                if trust.isAuthority {
                    note(String(localized: """
                    This is the mkcert authority of this gateway's computer: a computer that trusts it also trusts every other \
                    certificate made with it there, so keep it to computers you own.
                    """))
                }
            }
            AgentCopyBox(value: trust.command)
            note(String(localized: "Ensure \(trust.variable) is set where \(name) runs."))
            Link(String(localized: "Trusting the gateway's certificate"), destination: agentDocs("trust-certificate"))
                .accessText(.label, color: Theme.accent)
        }
    }

    private func blocked(_ text: AgentBlockText) -> some View {
        AccessBanner(message: [text.title, text.detail, text.remedy].filter { !$0.isEmpty }.joined(separator: "\n\n"))
    }

    private func note(_ text: String) -> some View {
        Text(text).accessText(.rowSecondary, color: AccessUI.secondary).fixedSize(horizontal: false, vertical: true)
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
        VStack(alignment: .leading, spacing: 12) {
            if addresses.count > 1 {
                Text(String(localized: "Address the agent machine connects to")).accessText(.cardTitle)
                ForEach(addresses) { address in
                    AccessOptionCard(
                        title: address.gatewayUrl,
                        detail: address.direct
                            ? String(localized: "direct to the gateway (recommended)")
                            : String(localized: "public address through a proxy, for machines outside your network"),
                        selected: address.gatewayUrl == (state.gatewayUrl ?? addresses.first?.gatewayUrl)
                    )
                    .onTapGesture { state.gatewayUrl = address.gatewayUrl }
                }
            }
            if !state.devices.isEmpty { reconnectChoice }
            code
            AccessProblemText(text: state.problem, top: 0)
        }
        .disabled(state.busy)
    }

    @ViewBuilder private var reconnectChoice: some View {
        Text(String(localized: "\(name) is already connected to this gateway. What is this code for?")).accessText(.cardTitle)
        ForEach(state.devices) { device in
            AccessOptionCard(
                title: String(localized: "Reconnect \(device.name)"),
                detail: status(device) + "\n" + String(localized: """
                Same device, new credentials: its watches and history stay, and its old credentials stop working. \
                Run the command on that machine, or on the machine replacing it.
                """),
                selected: state.target == .device(device.id)
            )
            .onTapGesture { state.choose(.device(device.id)) }
        }
        AccessOptionCard(
            title: String(localized: "Connect another machine"),
            detail: String(localized: "A separate agent device, for a machine that is not connected yet."),
            selected: state.target == .another
        )
        .onTapGesture { state.choose(.another) }
    }

    @ViewBuilder private var code: some View {
        if let pending = state.pending {
            Text(String(localized: """
            Pairing code \(pending.pairingCode) is in the commands below. It works once and expires at \(time(pending.expiresAt)).
            """))
            .accessText(.rowSecondary)
            .fixedSize(horizontal: false, vertical: true)
        } else {
            Button(buttonTitle) { Task { await create() } }
                .buttonStyle(AccessSecondaryButtonStyle())
                .disabled(!state.isChosen)
            Text(hint).accessText(.rowSecondary, color: AccessUI.secondary).fixedSize(horizontal: false, vertical: true)
        }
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

    private func time(_ millis: Int64) -> String {
        Date(timeIntervalSince1970: Double(millis) / 1000).formatted(date: .omitted, time: .shortened)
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
