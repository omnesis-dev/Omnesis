// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The agents of the host a connection is bound to: each one's access level for the person it acts for, each
/// person's default for the agents not named, and where the host receives watch firings.
@available(iOS 17.0, *)
struct AccessHostView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let connection: AccessConnectionDetail
    /// Reads the connection page's hosts again after a change here.
    let changed: () async -> Void
    @State private var identity: AccessHostIdentity
    @State private var levels: [AccessLevelSummary]
    @State private var editing = false
    @State private var change: AccessHostChange?
    @State private var hook: AccessConnectionHookModel
    @State private var busy = false
    @State private var notice: String?

    init(
        connection: AccessConnectionDetail,
        overview: AccessOverview,
        identity: AccessHostIdentity,
        previewHook: AccessConnectionHookState? = nil,
        previewNotice: String? = nil,
        changed: @escaping () async -> Void = {}
    ) {
        self.connection = connection
        self.changed = changed
        _identity = State(initialValue: identity)
        _levels = State(initialValue: accessLevelsByName(overview))
        _hook = State(initialValue: AccessConnectionHookModel(connectionId: connection.id, preview: previewHook))
        _notice = State(initialValue: previewNotice)
    }

    private var binding: AccessHostBinding? {
        identity.bindings.first { $0.connectionId == connection.id }
    }

    var body: some View {
        Form { if let binding { page(binding) } }
            .groupedPage()
            .refreshable { await reload() }
            .disabled(busy)
            .navigationTitle(String(localized: "Agent host"))
            .navigationBarTitleDisplayMode(.inline)
            // Pinned: a change near the end of a long page must not report where its reader cannot see it.
            .safeAreaInset(edge: .bottom) {
                if let notice {
                    Text(notice)
                        .font(.footnote)
                        .foregroundStyle(Theme.success)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        // In line with the text of the rows, not with the edge of their group.
                        .padding(.horizontal, 2 * Theme.Spacing.lg)
                        .padding(.vertical, Theme.Spacing.md)
                        .background(Theme.bgPrimary)
                }
            }
            .task { await hook.load(store.access) }
            .sheet(isPresented: $editing) {
                AccessHostBindingSheet(connection: connection, binding: binding, audiences: identity.audiences) {
                    await reload()
                    // Unbound, there is no host left to show.
                    if binding == nil { dismiss() }
                }
            }
            .sheet(item: $change) { change in
                if let binding {
                    AccessHostChangeSheet(change: change, binding: binding, levels: levels) { said in
                        notice = said
                        await reload()
                    }
                }
            }
    }

    @ViewBuilder private func page(_ binding: AccessHostBinding) -> some View {
        Section {
            PageHeader(title: connection.name, detail: about(binding)) {
                if binding.isExpired { StatusLine(text: String(localized: "Expired"), color: Theme.danger) }
            }
        }
        ForEach(binding.people) { person(binding, $0) }
        if !binding.isExpired {
            Section {
                Button(String(localized: "Name an agent…")) { change = .agent(person: nil, nil) }
                if !levels.isEmpty {
                    Button(String(localized: "Default for another person…")) { change = .fallback(person: nil, levelId: nil) }
                }
            }
            .groupedRows()
        }
        Section {
            if hook.offered(store.watchesEnabled) {
                NavigationLink {
                    AccessConnectionHookView(model: hook, locked: binding.isExpired)
                } label: {
                    GroupedRow(
                        title: String(localized: "Watch hook"),
                        caption: hook.summary,
                        captionColor: hook.state.hook?.suspended == true ? Theme.danger : Theme.textSecondary
                    )
                }
            }
            Button(String(localized: "Edit host…")) { editing = true }
        }
        .groupedRows()
    }

    private func about(_ binding: AccessHostBinding) -> String {
        if binding.isExpired {
            return binding.issuer + "\n" + String(localized: """
            Nothing calls through this connection while it is expired. Its agents and defaults stand until it is removed; \
            you can still deny or remove agents and clear defaults.
            """)
        }
        guard let ceiling = connection.level?.name else { return binding.issuer }
        return binding.issuer + "\n" + String(localized: "Connection level: \(ceiling), the most any agent can read")
    }

    // MARK: People

    private func person(_ binding: AccessHostBinding, _ entry: AccessHostPerson) -> some View {
        Section {
            ForEach(entry.agents) { agent in
                GroupedOpenRow { change = .agent(person: entry, agent) } label: {
                    row(accessHostAgentShortName(agent.agent), agent.levelId, beyond: agent.beyondConnection == true)
                }
            }
            if entry.offersDefault {
                GroupedOpenRow { change = .fallback(person: entry.person, levelId: entry.other?.levelId) } label: {
                    row(
                        String(localized: "Default for other agents"),
                        entry.other?.levelId,
                        beyond: entry.other?.beyondConnection == true
                    )
                }
            }
        } header: {
            Text(verbatim: entry.person)
        }
        .groupedRows()
    }

    private func row(_ title: String, _ levelId: String?, beyond: Bool) -> some View {
        GroupedRow(title: title, caption: levelLine(levelId, beyond: beyond))
    }

    private func levelLine(_ levelId: String?, beyond: Bool) -> String {
        let level = levelId.map(levelName) ?? String(localized: "No access")
        guard beyond else { return level }
        let limit = connection.level.map {
            String(localized: "Allows more than this connection's level “\($0.name)”. Calls get only what both allow.")
        } ?? String(localized: "Allows more than this connection's level. Calls get only what both allow.")
        return level + "\n" + limit
    }

    private func levelName(_ id: String) -> String {
        levels.first { $0.id == id }?.name ?? ""
    }

    private func reload() async {
        guard let client = store.access else { return }
        async let overview = try? client.overview()
        async let hosts = try? client.hostIdentity()
        let (freshOverview, freshHosts) = await (overview, hosts)
        guard client.isCurrent(store.access) else { return }
        if let freshOverview { levels = accessLevelsByName(freshOverview) }
        if let freshHosts { identity = freshHosts }
        await changed()
    }
}
#endif
