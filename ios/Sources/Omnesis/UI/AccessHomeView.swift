// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Access page: every access level with what it allows and the connections that use it.
@available(iOS 17.0, *)
struct AccessHomeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var overview: AccessOverview?
    @State private var error: Error?
    @State private var creating = false
    @State private var connecting = false
    @State private var menuOpen = false
    @State private var editingLevelId: String?
    @State private var deletion: AccessLevelDeletionPrompt?
    @State private var deleting = false
    /// Agent logos already in hand, by the app name they are drawn for, for previews and snapshots.
    private var previewLogos: [String: UIImage] = [:]

    /// `previewDeleting` opens the delete dialog of that level: its confirmation, or why it is still in use.
    init(
        previewOverview: AccessOverview? = nil,
        previewDeleting: AccessLevelSummary? = nil,
        previewMenuOpen: Bool = false,
        previewLogos: [String: UIImage] = [:]
    ) {
        self.previewLogos = previewLogos
        _overview = State(initialValue: previewOverview)
        _menuOpen = State(initialValue: previewMenuOpen)
        _deletion = State(initialValue: previewOverview.flatMap { overview in
            previewDeleting.map { AccessLevelDeletionPrompt(level: $0, overview: overview) }
        })
    }

    var body: some View {
        AccessFrame {
            AccessTopBar(title: String(localized: "Access")) { AccessBarButton(String(localized: "Back")) { dismiss() } } trailing: {
                Button { menuOpen.toggle() } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Theme.accent)
                        .frame(width: 44, height: 44, alignment: .trailing)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Access actions")
                .disabled(overview == nil)
            }
        } content: {
            if let overview {
                AccessScroll { levels(overview) }.refreshable { await load() }.disabled(deleting)
            } else if let error {
                GatewayErrorView(context: "load access levels", error: error, onRetry: { Task { await load() } })
            } else {
                LoadingSkeleton(style: .cards, label: String(localized: "Loading access…")).page
            }
        } footer: {
            EmptyView()
        }
        .overlay {
            if menuOpen {
                AccessMenu(items: [
                    .init(title: AccessConnectionCopy.newLevel, symbol: "plus") { creating = true },
                    .init(title: AccessConnectionCopy.connectAgent, symbol: "link") { connecting = true },
                ]) { menuOpen = false }
            }
        }
        .overlay { if let deletion { dialog(deletion) } }
        .task { if overview == nil { await load() } }
        .navigationDestination(item: $editingLevelId) { id in
            if let overview, let level = overview.levels.first(where: { $0.id == id }) {
                AccessLevelEditorView(
                    level: level,
                    overview: overview,
                    offerWatches: store.watchesEnabled,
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
        .sheet(isPresented: $connecting) { AccessAuthorizationSheet() }
    }

    @ViewBuilder private func levels(_ overview: AccessOverview) -> some View {
        let listed = accessLevelsByName(overview)
        ForEach(Array(listed.enumerated()), id: \.element.id) { index, level in
            levelGroup(level, overview: overview)
            if index < listed.count - 1 { AccessDivider() }
        }
        Text(overview.levels.isEmpty
            ? String(localized: "No access levels yet.")
            : String(localized: "Touch and hold an access level to delete it."))
            .accessText(.caption, color: AccessUI.muted)
            .fontWeight(.regular)
            .padding(.top, 8)
    }

    private func levelGroup(_ level: AccessLevelSummary, overview: AccessOverview) -> some View {
        let usage = AccessLevelUsage(level: level, overview: overview)
        let connections = accessLevelConnections(level: level, overview: overview, nowMillis: Int64(Date().timeIntervalSince1970 * 1000))
        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(level.name).accessText(.heading)
                    AccessCapabilityPills(holdings: accessCapabilityHoldings(rules: level.rules))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(AccessUI.muted)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 12) {
                ForEach(connections) { connection in
                    AccessLevelConnectionRow(connection: connection, previewLogo: connection.clientName.flatMap { previewLogos[$0] })
                }
                AccessIntegrationNames(names: usage.integrations)
                if connections.isEmpty, usage.integrations.isEmpty {
                    Text(AccessConnectionCopy.connectionCount(0)).accessText(.subtitle, color: AccessUI.muted)
                }
            }
            .padding(.leading, 14)
            .overlay(alignment: .leading) { Rectangle().fill(AccessUI.divider).frame(width: 2) }
        }
        .padding(.vertical, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .onTapGesture { editingLevelId = level.id }
        .onLongPressGesture { deletion = AccessLevelDeletionPrompt(level: level, overview: overview) }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Delete access level") { deletion = AccessLevelDeletionPrompt(level: level, overview: overview) }
    }

    private func dialog(_ prompt: AccessLevelDeletionPrompt) -> some View {
        AccessDialog(
            title: prompt.title,
            message: prompt.refusal ?? String(localized: "This cannot be undone."),
            actions: prompt.refusal == nil
                ? [
                    .init(title: String(localized: "Cancel")) { deletion = nil },
                    .init(title: String(localized: "Delete"), destructive: true) {
                        deletion = nil
                        Task { await delete(prompt.level) }
                    },
                ]
                : [.init(title: String(localized: "OK")) { deletion = nil }]
        )
    }

    private func delete(_ level: AccessLevelSummary) async {
        guard let client = store.access, !deleting else { return }
        deleting = true
        defer { deleting = false }
        do {
            try await client.deleteLevel(id: level.id)
        } catch {
            guard client.isCurrent(store.access) else { return }
            if let refusal = accessLevelDeletionFailureMessage(error) {
                deletion = AccessLevelDeletionPrompt(
                    level: level,
                    refusal: refusal,
                    inUse: accessLevelMutationCode(error) == "level-in-use"
                )
            }
        }
        await load()
    }

    private func load() async {
        guard let client = store.access else { return }
        do {
            let value = try await client.overview()
            try Task.checkCancellation()
            guard client.isCurrent(store.access) else { return }
            overview = value
            error = nil
        } catch is CancellationError {} catch { self.error = error }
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
        HStack(alignment: .center, spacing: 10) {
            logo
                .grayscale(connection.isActive ? 0 : 1)
                .opacity(connection.isActive ? 1 : 0.6)
            VStack(alignment: .leading, spacing: 2) {
                Text(connection.name)
                    .accessText(.subtitle, color: connection.isActive ? Theme.textPrimary : AccessUI.muted)
                    .lineLimit(2)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if connection.isActive {
                        // Sits on the first line of the detail, a point above its baseline, when the line wraps.
                        Circle()
                            .fill(Theme.success)
                            .frame(width: 7, height: 7)
                            .alignmentGuide(.firstTextBaseline) { $0.height + 1 }
                            .accessibilityHidden(true)
                    }
                    Text(connection.detail)
                        .accessText(.caption, color: AccessUI.muted)
                        .fontWeight(.regular)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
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
    init(level: AccessLevelSummary, overview: AccessOverview) {
        let block = AccessLevelUsage(level: level, overview: overview).deletionBlock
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

#Preview("Connection rows") {
    let overview = PreviewMocks.accessConnectedAgentsOverview
    VStack(alignment: .leading, spacing: 16) {
        ForEach(overview.levels) { level in
            ForEach(accessLevelConnections(level: level, overview: overview, nowMillis: Int64(Date().timeIntervalSince1970 * 1000))) {
                AccessLevelConnectionRow(connection: $0, previewLogo: $0.clientName.flatMap { PreviewMocks.accessAgentLogos[$0] })
            }
        }
    }
    .padding()
    .background(Theme.bgPrimary)
    .environment(AppStore.preview())
}

#Preview("Access menu") {
    NavigationStack { AccessHomeView(previewOverview: PreviewMocks.accessCanonicalOverview, previewMenuOpen: true) }
        .environment(AppStore.preview())
}

#Preview("Delete an access level") {
    let overview = PreviewMocks.accessCanonicalOverview
    NavigationStack { AccessHomeView(previewOverview: overview, previewDeleting: overview.levels[1]) }.environment(AppStore.preview())
}

#Preview("Access level still in use") {
    let overview = PreviewMocks.accessCanonicalOverview
    NavigationStack { AccessHomeView(previewOverview: overview, previewDeleting: overview.levels[0]) }.environment(AppStore.preview())
}
#endif

#endif
