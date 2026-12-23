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
            AccessFrame {
                AccessTopBar(title: AccessConnectionCopy.connectAgent) { AccessBarButton(String(localized: "Close")) { dismiss() } }
            } content: {
                if model.overview != nil {
                    AccessScroll { page }.refreshable { await model.refresh() }
                } else if let error = model.loadError {
                    GatewayErrorView(context: "load the connect guide", error: error, onRetry: { Task { await model.refresh() } })
                } else {
                    LoadingSkeleton(style: .cards, label: String(localized: "Loading access…")).page
                }
            } footer: { EmptyView() }
                .navigationDestination(item: $route) { route in
                    AgentSetupView(model: model, agentId: route.id, previewLogo: previewLogos[route.id]) { review = .init(id: $0) }
                }
        }
        .task { await poll() }
        .sheet(item: $review, onDismiss: reviewed) { AccessAuthorizationSheet(requestId: $0.id) }
        .sheet(isPresented: $enteringCode, onDismiss: reviewed) { AccessAuthorizationSheet() }
    }

    @ViewBuilder private var page: some View {
        AgentArrivalCard(arrival: model.arrival) { review = .init(id: $0) }
        AccessSectionHeading(String(localized: "Where does the agent run?"), first: true)
        VStack(spacing: 10) {
            ForEach(AgentLocation.allCases) { location in
                AccessOptionCard(title: location.title, detail: location.detail, selected: model.location == location)
                    .onTapGesture { model.location = location }
            }
        }
        AccessSectionHeading(String(localized: "MCP server address"))
        AgentAddressSection(model: model)
        if let guide = model.guide, let address = model.address {
            AccessSectionHeading(String(localized: "Setup for common agents"))
            let setups = guide.setups(at: model.location, address: address)
            ForEach(Array(setups.enumerated()), id: \.element.id) { index, setup in
                agentRow(setup, last: index == setups.count - 1)
            }
        }
        AccessSectionHeading(String(localized: "If the sign-in page shows a code, enter it here"))
        Button(String(localized: "Enter code")) { enteringCode = true }.buttonStyle(AccessSecondaryButtonStyle())
    }

    private func agentRow(_ setup: AgentSetup, last: Bool) -> some View {
        Button { route = .init(id: setup.id) } label: {
            AccessRow(last: last, dividerInset: 38) {
                HStack(spacing: 14) {
                    AgentSetupLogo(name: setup.name, preview: previewLogos[setup.id], size: 24)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: setup.name).accessText(.rowTitle)
                        if setup.block != nil {
                            Text(String(localized: "Cannot use this address")).accessText(.rowSecondary, color: Theme.danger)
                        }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(AccessUI.muted)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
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

/// What happened since the guide opened: an agent asking to connect, or one that now is.
@available(iOS 17.0, *)
struct AgentArrivalCard: View {
    let arrival: AgentArrival
    let review: (String) -> Void

    var body: some View {
        if let request = arrival.request {
            card(String(localized: "\(request.clientName) is asking to connect."), symbol: "person.badge.key") {
                Button(String(localized: "Review request")) { review(request.id) }.buttonStyle(AccessPrimaryButtonStyle())
            }
        } else if let connection = arrival.connection {
            card(String(localized: "\(connection) is connected."), symbol: "checkmark.circle.fill") { EmptyView() }
        }
    }

    private func card(_ text: String, symbol: String, @ViewBuilder action: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Image(systemName: symbol).foregroundStyle(Theme.success).accessibilityHidden(true)
                Text(text).accessText(.cardTitle).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            action()
        }
        .padding(AccessUI.cardPadding)
        .background(AccessUI.surface, in: .rect(cornerRadius: AccessUI.cardRadius))
        .padding(.bottom, AccessUI.headerGap)
    }
}

/// The address the agent gets at the chosen location, or why there is none yet.
@available(iOS 17.0, *)
struct AgentAddressSection: View {
    let model: AgentConnectModel

    var body: some View {
        if let guide = model.guide {
            switch model.location {
            case _ where guide.predatesLocations && model.addresses.isEmpty:
                AccessBanner(message: String(localized: "Your gateway needs an update before this app can show its addresses here."))
            case .home where !guide.homeOffered:
                AccessBanner(message: String(localized: """
                This gateway listens on its own computer only, so other computers can't reach it. \
                Run the agent on that computer, or reach the gateway from away.
                """))
            case .home where !guide.homeAllowed: allowHome
            case .home where model.addresses.isEmpty:
                AccessBanner(message: String(localized: """
                This gateway found no address of its own on your home network. \
                Check that its computer is connected to it.
                """))
            case .away where model.addresses.isEmpty:
                AccessBanner(message: String(localized: """
                This gateway has no address away from home yet. Set one up in Settings, Connectivity.
                """))
            case .machine where model.addresses.isEmpty:
                AccessBanner(message: String(localized: "No address for the gateway's computer answers right now."))
            default: choices(guide)
            }
        } else {
            AccessBanner(message: String(localized: """
            Authorizing an MCP client runs over OAuth, which needs an address for the gateway. \
            Set one up in Settings, Connectivity and this page will offer it.
            """))
        }
    }

    private func choices(_ guide: AgentConnectGuide) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.addresses.count > 1 {
                VStack(spacing: 10) {
                    ForEach(model.addresses) { address in
                        AccessOptionCard(
                            title: address.label,
                            detail: address.resource,
                            selected: address == model.address
                        )
                        .onTapGesture { model.pick(address) }
                    }
                }
            }
            if let address = model.address { AgentCopyBox(value: address.resource) }
            if model.location == .machine {
                note(guide.machineProblem?.message
                    ?? String(localized: "Only programs on the gateway's computer can use this address, and it needs no certificate step."))
            }
        }
    }

    private var allowHome: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(String(localized: "Agents on your home network can't sign in yet.")).accessText(.cardTitle)
            note("• " + String(localized: "Any device on your network can reach the sign-in page. You still approve each agent."))
            note("• " + String(localized: "The agent's computer has to trust this gateway's certificate."))
            note("• " + String(localized: "Hosted apps such as ChatGPT can't use it."))
            Button {
                Task { await model.allowHomeNetwork() }
            } label: {
                Text(model.allowingHome ? String(localized: "Allowing…") : String(localized: "Allow agents on my home network"))
            }
            .buttonStyle(AccessSecondaryButtonStyle())
            .disabled(model.allowingHome)
            AccessProblemText(text: model.homeProblem, top: 0)
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).accessText(.rowSecondary, color: AccessUI.secondary).fixedSize(horizontal: false, vertical: true)
    }
}

/// Text meant for another computer: shown in full, with a button to copy it and one to send it there.
@available(iOS 17.0, *)
struct AgentCopyBox: View {
    let value: String
    var title: String?
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let title { Text(title).accessText(.label, color: AccessUI.secondary) }
            Text(verbatim: value)
                .scaledFont(size: 14, design: .monospaced)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 24) {
                Button {
                    UIPasteboard.general.string = value
                    copied = true
                } label: {
                    Label(
                        copied ? String(localized: "Copied") : String(localized: "Copy"),
                        systemImage: copied ? "checkmark" : "doc.on.doc"
                    )
                }
                ShareLink(item: value) { Label(String(localized: "Share"), systemImage: "square.and.arrow.up") }
                Spacer(minLength: 0)
            }
            .buttonStyle(.plain)
            .accessText(.label, color: Theme.accent)
            .frame(minHeight: 28)
        }
        .padding(AccessUI.cardPadding)
        .background(AccessUI.surface, in: .rect(cornerRadius: AccessUI.cardRadius))
        .onChange(of: value) { copied = false }
        .task(id: copied) {
            guard copied, await (try? Task.sleep(for: .seconds(2))) != nil else { return }
            copied = false
        }
    }
}
#endif
