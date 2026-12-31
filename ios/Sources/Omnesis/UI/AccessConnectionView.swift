// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One connected agent: when it signed in and was last used, its access level, and what the owner can do with it.
@available(iOS 17.0, *)
struct AccessConnectionView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let connectionId: String
    /// Reads the Access page again after a change here.
    let changed: () async -> Void
    @State private var overview: AccessOverview
    @State private var hosts: AccessHostIdentity?
    @State private var renaming = false
    @State private var moving = false
    @State private var removing = false
    @State private var busy = false
    @State private var problem: String?
    @State private var hostOpen = false
    @State private var binding = false
    @State private var policy: AccessPolicyTextRoute?
    private let previewLogo: UIImage?

    init(
        connectionId: String,
        overview: AccessOverview,
        previewHosts: AccessHostIdentity? = nil,
        previewLogo: UIImage? = nil,
        changed: @escaping () async -> Void = {}
    ) {
        self.connectionId = connectionId
        self.changed = changed
        self.previewLogo = previewLogo
        _overview = State(initialValue: overview)
        _hosts = State(initialValue: previewHosts)
    }

    private var detail: AccessConnectionDetail? {
        AccessConnectionDetail(id: connectionId, overview: overview, nowMillis: Int64(Date().timeIntervalSince1970 * 1000))
    }

    var body: some View {
        Group {
            if let detail {
                Form { page(detail) }.groupedPage().refreshable { await reload() }.disabled(busy)
            } else {
                ContentUnavailableView(problem ?? AccessConnectionManagementCopy.gone, systemImage: "link")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bgPrimary.ignoresSafeArea())
        .navigationTitle(String(localized: "Connection"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await loadHosts() }
        .sheet(isPresented: $renaming) {
            if let detail { AccessRenameConnectionSheet(connection: detail) { await reload() } }
        }
        .sheet(isPresented: $moving) {
            if let detail { AccessMoveConnectionSheet(connection: detail, overview: overview) { await reload() } }
        }
        .sheet(isPresented: $binding) {
            if let detail, let hosts {
                AccessHostBindingSheet(connection: detail, binding: nil, audiences: hosts.audiences) {
                    await loadHosts()
                    hostOpen = true
                }
            }
        }
        .sheet(isPresented: $removing) {
            if let detail {
                AccessRemoveConnectionSheet(connection: detail, level: detail.levelLeftUnused(hostUses: hosts?.levelUses ?? [:])) {
                    await remove(detail, deleting: $0)
                }
            }
        }
        .navigationDestination(item: $policy) { PrivacyPolicyScreen(familyId: $0.familyId, name: $0.name) }
        .navigationDestination(isPresented: $hostOpen) {
            if let detail, let hosts {
                AccessHostView(connection: detail, overview: overview, identity: hosts) { await loadHosts() }
            }
        }
    }

    @ViewBuilder private func page(_ detail: AccessConnectionDetail) -> some View {
        Section {
            HStack(spacing: Theme.Spacing.md) {
                AgentSetupLogo(name: detail.clientName ?? "", preview: previewLogo, size: 40)
                PageHeader(title: detail.name, detail: detail.clientName.map(AccessConnectionCopy.signedInFrom)) {
                    if let label = detail.state.label {
                        StatusLine(text: label, color: detail.state == .pending ? Theme.textSecondary : Theme.danger)
                    }
                }
            }
            .pageHeaderRow()
        }
        if let problem {
            Section { AccessProblemRow(text: problem) }.groupedRows()
        }
        level(detail)
        facts(detail)
        actions(detail)
    }

    private func level(_ detail: AccessConnectionDetail) -> some View {
        Section(AccessConnectionCopy.levelSection) {
            HStack(spacing: Theme.Spacing.md) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(detail.level?.name ?? String(localized: "Its own permissions")).foregroundStyle(Theme.textPrimary)
                    AccessCapabilityPills(holdings: accessCapabilityHoldings(rules: detail.grant.rules))
                }
                .padding(.vertical, 2)
                Spacer(minLength: 0)
                if detail.isLive, store.takesOwnerActions {
                    Button(String(localized: "Change")) { moving = true }
                        .buttonStyle(.borderless)
                        .frame(minHeight: Theme.tapTarget)
                        .accessibilityLabel(String(localized: "Move to another access level"))
                }
            }
            if let reviewed = accessReviewingPolicy(rules: detail.grant.rules, in: overview) {
                GroupedOpenRow(title: String(localized: "Privacy policy"), caption: reviewed.name.map(privacyPolicyDisplayName)) {
                    policy = .init(familyId: reviewed.id, name: reviewed.name)
                }
                .accessibilityIdentifier("access.connection.policy")
            }
        }
        .groupedRows()
    }

    private func facts(_ detail: AccessConnectionDetail) -> some View {
        Section(String(localized: "Connection")) {
            LabeledContent("Last used", value: detail.lastUsedAt.map { formatUnixMillisAgo($0) } ?? AccessConnectionCopy.neverUsed)
            if detail.signIns.count > 1 {
                ForEach(detail.signIns) { signIn($0) }
            } else {
                LabeledContent("Signed in", value: signedIn(detail))
            }
            if let expiresAt = detail.grant.expiresAt { LabeledContent("Access expires", value: day(expiresAt)) }
            GatewaySettingsCopyRow(text: detail.id, label: String(localized: "Connection ID"))
        }
        .groupedRows()
    }

    private func signIn(_ signIn: AccessCredentialSummary) -> some View {
        let facts = [
            signIn.createdAt.map { String(localized: "Signed in \(day($0))") }, AccessConnectionCopy.lastUsed(signIn.lastUsedAt),
        ]
        return GroupedRow(
            title: signIn.clientName.flatMap(accessConnectionTrimmedName) ?? signIn.label,
            caption: facts.compactMap(\.self).joined(separator: "\n")
        )
    }

    @ViewBuilder private func actions(_ detail: AccessConnectionDetail) -> some View {
        Section {
            Button(String(localized: "Rename…")) { renaming = true }
            // Only a gateway that answered about agent hosts can bind one.
            if store.takesOwnerActions, hosts != nil, detail.isLive || isBound {
                if isBound {
                    GroupedOpenRow { hostOpen = true } label: { GroupedRow(title: String(localized: "Agent host and its agents")) }
                } else {
                    Button(String(localized: "Agent host…")) { binding = true }
                }
            }
        } footer: {
            if !store.takesOwnerActions {
                Text(String(localized: "Update this gateway to move or remove connections from this phone."))
            }
        }
        .groupedRows()
        if store.takesOwnerActions {
            Section {
                Button(String(localized: "Remove connection…"), role: .destructive) { removing = true }
                    .accessibilityIdentifier("access.connection.remove")
            }
            .groupedRows()
        }
    }

    private var isBound: Bool {
        hosts?.bindings.contains { $0.connectionId == connectionId } == true
    }

    private func signedIn(_ detail: AccessConnectionDetail) -> String {
        if let newest = detail.signIns.first { return newest.createdAt.map(day) ?? "–" }
        return detail.state == .signedOut ? String(localized: "No active sign-in") : String(localized: "No sign-in yet")
    }

    private func day(_ millis: Int64) -> String {
        Date(timeIntervalSince1970: Double(millis) / 1000).formatted(date: .abbreviated, time: .shortened)
    }

    // MARK: Removing

    /// Ends the connection, then deletes its level when the owner asked for that too. A level the gateway still
    /// finds in use is kept, and the page says so before it closes.
    private func remove(_ detail: AccessConnectionDetail, deleting level: AccessLevelSummary?) async {
        guard let client = store.access, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await client.removeConnection(id: detail.id)
        } catch {
            problem = accessActionFailure(error, fallback: AccessConnectionManagementCopy.removeFailed)
            await reload()
            return
        }
        if let level {
            do {
                try await client.deleteLevel(id: level.id)
            } catch {
                problem = accessLevelMutationCode(error) == "level-in-use"
                    ? String(localized: """
                    The access level “\(level.name)” is still used by another connection or an integration, so it was kept.
                    """)
                    : String(localized: "“\(detail.name)” removed. Its access level “\(level.name)” could not be deleted.")
                await reload()
                return
            }
        }
        await changed()
        dismiss()
    }

    // MARK: Loading

    private func reload() async {
        guard let client = store.access else { return }
        await changed()
        guard let fresh = try? await client.overview(), client.isCurrent(store.access) else { return }
        overview = fresh
        await loadHosts()
    }

    private func loadHosts() async {
        guard let client = store.access, let fresh = try? await client.hostIdentity(), client.isCurrent(store.access) else { return }
        hosts = fresh
    }
}

extension AppStore {
    /// Whether this gateway takes the owner's decisions about connections from the phone.
    var takesOwnerActions: Bool {
        statusSnapshot?.capabilities.supportsOwnerActions == true
    }
}
#endif
