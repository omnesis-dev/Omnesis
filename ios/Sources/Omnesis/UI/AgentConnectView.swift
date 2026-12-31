// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The connect guide: where the agent runs, the address it gets there, and how each common agent is set up with it.
/// Everything here is copied or shared to the computer the agent runs on. A sign-in that starts meanwhile shows at
/// the top, ready to review.
@available(iOS 17.0, *)
struct AgentConnectView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: AgentConnectModel
    @State private var route: AgentSetupRoute?
    @State private var review: AgentReview?
    @State private var enteringCode = false
    @State private var account = OmnesisAccountModel.live()
    /// Called once a request was reviewed, so the page beneath can read the access again.
    private let changed: () -> Void
    private var previewLogos: [String: UIImage] = [:]

    init(service: AgentConnectService?, changed: @escaping () -> Void = {}) {
        _model = State(initialValue: AgentConnectModel(service: service))
        self.changed = changed
    }

    init(previewModel: AgentConnectModel, previewLogos: [String: UIImage] = [:]) {
        _model = State(initialValue: previewModel)
        self.previewLogos = previewLogos
        changed = {}
    }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(AccessConnectionCopy.connectAgent)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(String(localized: "Close")) { dismiss() } }
                }
                .navigationDestination(item: $route) { route in
                    AgentSetupView(model: model, agentId: route.id, previewLogo: previewLogos[route.id]) { review = .init(id: $0) }
                }
                .navigationDestination(for: SettingsDestination.self) { GatewayDestinationView(destination: $0, account: account) }
        }
        .omnesisColorScheme()
        .task { await poll() }
        .sheet(item: $review, onDismiss: reviewed) { AccessAuthorizationSheet(requestId: $0.id) }
        .sheet(isPresented: $enteringCode, onDismiss: reviewed) { AccessAuthorizationSheet() }
    }

    @ViewBuilder private var content: some View {
        if model.overview != nil {
            Form { page }.groupedPage().refreshable { await model.refresh() }
        } else if let error = model.loadError {
            GatewayErrorView(context: "load the connect guide", error: error, onRetry: { Task { await model.refresh() } })
                .background(Theme.bgPrimary.ignoresSafeArea())
        } else {
            LoadingSkeleton(style: .cards, label: String(localized: "Loading access…"))
                .page
                .background(Theme.bgPrimary.ignoresSafeArea())
        }
    }

    @ViewBuilder private var page: some View {
        AgentArrivalCard(arrival: model.arrival) { review = .init(id: $0) }
        Section(String(localized: "Where does the agent run?")) {
            ForEach(AgentLocation.allCases) { location in
                GroupedChoice(selected: model.location == location) { model.location = location } label: {
                    GroupedRow(title: location.title, caption: location.detail)
                }
            }
        }
        .groupedRows()
        AgentAddressSection(model: model)
        if let guide = model.guide, let address = model.address {
            Section(String(localized: "Set up the agent")) {
                ForEach(guide.setups(at: model.location, address: address)) { setup in
                    GroupedOpenRow { route = .init(id: setup.id) } label: { agentRow(setup) }
                }
            }
            .groupedRows()
        }
        Section {
            Button(String(localized: "Enter code")) { enteringCode = true }
        } footer: {
            Text(String(localized: "If the sign-in page shows a code, enter it here"))
        }
        .groupedRows()
    }

    private func agentRow(_ setup: AgentSetup) -> some View {
        HStack(spacing: Theme.Spacing.md) {
            AgentSetupLogo(name: setup.name, preview: previewLogos[setup.id], size: 24)
            GroupedRow(
                title: setup.name,
                caption: setup.block == nil ? nil : String(localized: "Cannot use this address"),
                captionColor: Theme.warning
            )
        }
    }

    /// An agent signs in while its owner is still at the other computer, so the guide keeps looking while it is open.
    private func poll() async {
        while !Task.isCancelled {
            await model.refresh()
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
        }
    }

    private func reviewed() {
        changed()
        Task { await model.refresh() }
    }
}

struct AgentSetupRoute: Hashable, Identifiable {
    let id: String
}

struct AgentReview: Identifiable {
    let id: String
}

/// An agent's logo, from the gateway, or already in hand for previews and snapshots.
@available(iOS 17.0, *)
struct AgentSetupLogo: View {
    let name: String
    var preview: UIImage?
    let size: CGFloat

    var body: some View {
        #if DEBUG
        if let preview {
            AgentLogoMark(clientName: name, previewImage: preview, size: size)
        } else {
            AgentLogoMark(clientName: name, size: size)
        }
        #else
        AgentLogoMark(clientName: name, size: size)
        #endif
    }
}

/// What happened since the guide opened: an agent asking to connect, one that may but has yet to sign in, or one that has.
@available(iOS 17.0, *)
struct AgentArrivalCard: View {
    let arrival: AgentArrival
    let review: (String) -> Void

    var body: some View {
        if let request = arrival.request {
            Section {
                said(String(localized: "\(request.clientName) is asking to connect."), symbol: "person.badge.key")
                Button(String(localized: "Review request")) { review(request.id) }
            }
            .groupedRows()
        } else if let allowed = arrival.allowed {
            Section {
                GroupedRow(
                    title: String(localized: "Permission saved for \(allowed)."),
                    caption: String(localized: "Return to its sign-in window to finish signing in."),
                    symbol: "hourglass",
                    symbolColor: Theme.textSecondary
                )
            }
            .groupedRows()
        } else if let connection = arrival.connection {
            Section { said(String(localized: "\(connection) is connected."), symbol: "checkmark.circle.fill") }.groupedRows()
        }
    }

    private func said(_ text: String, symbol: String) -> some View {
        GroupedRow(title: text, symbol: symbol, symbolColor: Theme.success)
    }
}

/// The address the agent gets at the chosen location, or why there is none yet.
@available(iOS 17.0, *)
struct AgentAddressSection: View {
    let model: AgentConnectModel

    var body: some View {
        Section {
            if let guide = model.guide { address(guide) } else {
                missing(String(localized: "Agents need an address where they can reach this gateway. Set one up in Connectivity."))
                AgentConnectivityLink()
            }
        } header: {
            Text(String(localized: "MCP server address"))
        } footer: {
            if model.location == .machine, model.address != nil, let guide = model.guide {
                Text(guide.machineProblem?.message
                    ?? String(localized: "Only programs on the gateway's computer can use this address, and it needs no certificate step."))
            }
        }
        .groupedRows()
    }

    @ViewBuilder private func address(_ guide: AgentConnectGuide) -> some View {
        switch model.location {
        case _ where guide.predatesLocations && model.addresses.isEmpty:
            missing(String(localized: "Your gateway needs an update before this app can show its addresses here."))
        case .home where !guide.homeOffered:
            missing(String(localized: """
            This gateway listens on its own computer only, so other computers can't reach it. \
            Run the agent on that computer, or reach the gateway from away.
            """))
        case .home where !guide.homeAllowed: allowHome
        case .home where model.addresses.isEmpty:
            missing(String(localized: """
            This gateway found no address of its own on your home network. \
            Check that its computer is connected to it.
            """))
        case .away where model.addresses.isEmpty:
            missing(String(localized: "This gateway has no address away from home yet. Set one up in Connectivity."))
            AgentConnectivityLink()
        case .machine where model.addresses.isEmpty:
            missing(String(localized: "No address for the gateway's computer answers right now."))
        default: choices
        }
    }

    private func missing(_ text: String) -> some View {
        GatewaySettingsNote(text: text, symbol: "exclamationmark.triangle.fill", tint: Theme.warning)
    }

    @ViewBuilder private var choices: some View {
        if model.addresses.count > 1 {
            ForEach(model.addresses) { address in
                GroupedChoice(selected: address == model.address) { model.pick(address) } label: {
                    GroupedRow(title: address.label, caption: address.resource)
                }
            }
        }
        if let address = model.address { AgentCopyBox(value: address.resource) }
    }

    @ViewBuilder private var allowHome: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(String(localized: "Agents on your home network can't sign in yet.")).foregroundStyle(Theme.textPrimary)
            Group {
                Text(String(localized: "Any device on your network can reach the sign-in page. You still approve each agent."))
                Text(String(localized: "The agent's computer has to trust this gateway's certificate."))
                Text(String(localized: "Hosted apps such as ChatGPT can't use it."))
            }
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
        Button {
            Task { await model.allowHomeNetwork() }
        } label: {
            Text(model.allowingHome ? String(localized: "Allowing…") : String(localized: "Allow agents on my home network"))
        }
        .disabled(model.allowingHome)
        .joinedBelow(model.homeProblem != nil)
        AccessProblemRow(text: model.homeProblem).joinedAbove()
    }
}

/// Opens the page where the gateway gets an address agents can use.
@available(iOS 17.0, *)
struct AgentConnectivityLink: View {
    var body: some View {
        NavigationLink(value: SettingsDestination.gateway(.connectivity)) {
            Text(String(localized: "Connectivity")).foregroundStyle(Theme.accent)
        }
    }
}

/// A row of text meant for another computer: shown in full, with a button to copy it and one to send it there.
@available(iOS 17.0, *)
struct AgentCopyBox: View {
    let value: String
    var title: String?
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let title { Text(title).font(.subheadline).foregroundStyle(Theme.textSecondary) }
            Text(verbatim: value)
                .font(Theme.monospace(size: 13))
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: Theme.Spacing.xl) {
                Button {
                    UIPasteboard.general.string = value
                    copied = true
                } label: {
                    action(copied ? String(localized: "Copied") : String(localized: "Copy"), copied ? "checkmark" : "doc.on.doc")
                }
                ShareLink(item: value) {
                    action(String(localized: "Share"), "square.and.arrow.up")
                }
            }
            .font(.subheadline)
            // Each answers its own tap: a plain button in a row of a form would take the whole row's.
            .buttonStyle(.borderless)
            .padding(.bottom, -Theme.Spacing.sm)
        }
        .onChange(of: value) { copied = false }
        .task(id: copied) {
            guard copied, await (try? Task.sleep(for: .seconds(2))) != nil else { return }
            copied = false
        }
    }

    /// Not a `Label`: a form sets its icon apart and starts the hairline below at its title.
    private func action(_ title: String, _ symbol: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: symbol).accessibilityHidden(true)
            Text(title)
        }
        .frame(minHeight: Theme.tapTarget)
    }
}
#endif
