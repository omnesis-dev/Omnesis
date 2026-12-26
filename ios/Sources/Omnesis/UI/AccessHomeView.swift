// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Access page: every access level with what it allows and the connections that use it. A level opens its editor,
/// a connection its own page, and an integration the choice of its level.
@available(iOS 17.0, *)
struct AccessHomeView: View {
    @Environment(AppStore.self) private var store
    @State private var overview: AccessOverview?
    @State private var error: Error?
    @State private var creating = false
    @State private var connecting = false
    @State private var editingLevelId: String?
    @State private var connectionId: String?
    @State private var integration: AccessLevelSummary.Device?
    @State private var hosts: AccessHostIdentity?
    /// Agent logos already in hand, by the app name they are drawn for, for previews and snapshots.
    private var previewLogos: [String: UIImage] = [:]

    init(previewOverview: AccessOverview? = nil, previewLogos: [String: UIImage] = [:]) {
        self.previewLogos = previewLogos
        _overview = State(initialValue: previewOverview)
    }

    var body: some View {
        Group {
            if let overview {
                Form { groups(overview) }.groupedPage().refreshable { await load() }
            } else if let error {
                GatewayErrorView(context: "load access levels", error: error, onRetry: { Task { await load() } })
            } else {
                LoadingSkeleton(style: .cards, label: String(localized: "Loading access…")).page
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle("Access")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button(AccessConnectionCopy.connectAgent, systemImage: "link") { connecting = true }
                    Button(AccessConnectionCopy.newLevel, systemImage: "plus") { creating = true }
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("Access actions")
                .disabled(overview == nil)
            }
        }
        .task { if overview == nil { await load() } }
        .navigationDestination(item: $editingLevelId) { id in
            if let overview, let level = overview.levels.first(where: { $0.id == id }) {
                AccessLevelEditorView(
                    level: level,
                    overview: overview,
                    offerWatches: store.watchesEnabled,
                    hostUses: hosts?.levelUses[id] ?? 0,
                    saved: { Task { await load() } }
                )
            }
        }
        .sheet(isPresented: $creating) {
            if let overview {
                NavigationStack {
                    AccessLevelEditorView(
                        level: nil,
                        overview: overview,
                        offerWatches: store.watchesEnabled,
                        saved: { Task { await load() } }
                    )
                }
            }
        }
        .navigationDestination(item: $connectionId) { id in
            if let overview {
                AccessConnectionView(
                    connectionId: id,
                    overview: overview,
                    previewLogo: AccessConnectionDetail(id: id, overview: overview, nowMillis: now)?.clientName.flatMap { previewLogos[$0] }
                ) { await load() }
            }
        }
        .sheet(isPresented: $connecting) {
            AgentConnectView(service: store.agentConnectService) { Task { await load() } }
        }
        .sheet(item: $integration) { device in
            AccessIntegrationLevelSheet(
                deviceId: device.id,
                name: device.name,
                levelId: overview?.levels.first { $0.devices?.contains(device) == true }?.id,
                overview: overview
            ) { await load() }
        }
    }

    @ViewBuilder private func groups(_ overview: AccessOverview) -> some View {
        if overview.levels.isEmpty {
            Section {
                PageHeader(
                    title: String(localized: "No assistant is connected"),
                    detail: String(localized: "Connect one, then choose what it may read. That choice is an access level, listed here.")
                )
            }
            Section { Button(AccessConnectionCopy.connectAgent) { connecting = true } }.groupedRows()
        }
        ForEach(accessLevelsByName(overview)) { level($0, overview: overview) }
        let others = accessUnlistedConnections(overview, nowMillis: now)
        if !others.isEmpty {
            Section(String(localized: "Other connections")) {
                ForEach(others) { connectionRow(.init(detail: $0)) }
            }
            .groupedRows()
        }
        approvalHook
    }

    /// The one setting here that is about every assistant rather than a level: who decides what they may be told.
    private var approvalHook: some View {
        Section {
            NavigationLink {
                ApprovalHookView()
            } label: {
                GroupedRow(
                    title: String(localized: "Approval hook"),
                    caption: String(localized: "Let a service you run decide pending approvals.")
                )
            }
            .accessibilityIdentifier("access.approvalHook")
        }
        .groupedRows()
    }

    /// A level with what it allows, then what uses it.
    private func level(_ level: AccessLevelSummary, overview: AccessOverview) -> some View {
        let hostUses = hosts?.levelUses[level.id] ?? 0
        let connections = accessLevelConnections(level: level, overview: overview, nowMillis: now)
        let devices = level.devices ?? []
        return Section {
            GroupedOpenRow { editingLevelId = level.id } label: { AccessLevelSummaryLabel(level: level) }
            ForEach(connections) { connectionRow($0) }
            ForEach(devices, id: \.id) { integrationRow($0) }
        } footer: {
            if connections.isEmpty, devices.isEmpty {
                Text(hostUses > 0
                    ? String(localized: "Used only by agent host grants and defaults (\(String(hostUses))).")
                    : AccessConnectionCopy.connectionCount(0))
            }
        }
        .groupedRows()
    }

    private var now: Int64 {
        Int64(Date().timeIntervalSince1970 * 1000)
    }

    private func connectionRow(_ connection: AccessLevelConnection) -> some View {
        GroupedOpenRow { connectionId = connection.connectionId } label: {
            AccessLevelConnectionRow(connection: connection, previewLogo: connection.clientName.flatMap { previewLogos[$0] })
        }
    }

    /// Choosing an integration's level is the owner's decision, which an older gateway keeps for its portal.
    @ViewBuilder private func integrationRow(_ device: AccessLevelSummary.Device) -> some View {
        let name = Label {
            GroupedRow(title: device.name, caption: String(localized: "Integration"), titleOnOneLine: true)
        } icon: {
            Image(systemName: "powerplug").foregroundStyle(Theme.textSecondary)
        }
        if store.takesOwnerActions {
            GroupedOpenRow { integration = device } label: { name }
        } else {
            name
        }
    }

    private func load() async {
        guard let client = store.access else { return }
        do {
            let value = try await client.overview()
            try Task.checkCancellation()
            guard client.isCurrent(store.access) else { return }
            overview = value
            error = nil
            // Only which levels agent hosts use: the page stands without it, and an older gateway has no hosts.
            if let identity = try? await client.hostIdentity(), client.isCurrent(store.access) { hosts = identity }
        } catch is CancellationError {} catch { self.error = error }
    }
}

/// An access level by its name and what it allows.
@available(iOS 17.0, *)
struct AccessLevelSummaryLabel: View {
    let level: AccessLevelSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(level.name).font(.body.weight(.semibold)).foregroundStyle(Theme.textPrimary)
            AccessCapabilityPills(holdings: accessCapabilityHoldings(rules: level.rules))
        }
        .padding(.vertical, 2)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

/// One connection under its access level: the logo of the app it signed in from, its name, and a line with a green
/// dot while it is live, the app's name and when it was last used. The portal's Connected agents rows read the same.
@available(iOS 17.0, *)
struct AccessLevelConnectionRow: View {
    let connection: AccessLevelConnection
    /// The logo already in hand, for previews and snapshots; the row otherwise reads it from the gateway.
    var previewLogo: UIImage?

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(connection.name)
                    .foregroundStyle(connection.isActive ? Theme.textPrimary : Theme.textSecondary)
                    .lineLimit(1)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if connection.isActive {
                        // Sits on the first line of the detail, a point above its baseline, when the line wraps.
                        Circle()
                            .fill(Theme.success)
                            .frame(width: 7, height: 7)
                            .alignmentGuide(.firstTextBaseline) { $0.height + 1 }
                            .accessibilityHidden(true)
                    }
                    Text(connection.detail).font(.footnote).foregroundStyle(Theme.textSecondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
            logo
                .grayscale(connection.isActive ? 0 : 1)
                .opacity(connection.isActive ? 1 : 0.6)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var logo: some View {
        #if DEBUG
        if let previewLogo {
            AgentLogoMark(clientName: connection.clientName, previewImage: previewLogo, size: 22)
        } else {
            AgentLogoMark(clientName: connection.clientName, size: 22)
        }
        #else
        AgentLogoMark(clientName: connection.clientName, size: 22)
        #endif
    }
}

/// What the delete dialog of an access level says: a confirmation, or why the level was kept.
struct AccessLevelDeletionPrompt {
    let level: AccessLevelSummary
    var refusal: String?
    var inUse = false

    init(level: AccessLevelSummary, refusal: String? = nil, inUse: Bool = false) {
        self.level = level
        self.refusal = refusal
        self.inUse = inUse
    }

    /// Asks for confirmation when nothing uses the level, and names what still does otherwise.
    init(level: AccessLevelSummary, overview: AccessOverview, hostUses: Int = 0) {
        let block = AccessLevelUsage(level: level, overview: overview, hostUses: hostUses).deletionBlock
        self.init(level: level, refusal: block, inUse: block != nil)
    }

    var title: String {
        guard refusal != nil else { return String(localized: "Delete “\(level.name)”?") }
        return inUse ? String(localized: "This access level is still in use") : String(localized: "This access level was not deleted")
    }
}

#if DEBUG
#Preview("Access") {
    NavigationStack { AccessHomeView(previewOverview: PreviewMocks.accessCanonicalOverview) }.environment(AppStore.preview())
}

#Preview("Access with connected agents") {
    NavigationStack {
        AccessHomeView(previewOverview: PreviewMocks.accessConnectedAgentsOverview, previewLogos: PreviewMocks.accessAgentLogos)
    }
    .environment(AppStore.preview())
}

#Preview("Access, nothing connected") {
    NavigationStack { AccessHomeView(previewOverview: PreviewMocks.accessEmptyOverview) }.environment(AppStore.preview())
}
#endif

#endif
