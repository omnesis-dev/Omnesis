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
    /// The agent whose removal would hand it its person's default, while the owner chooses.
    @State private var fallback: AccessHostBinding.Agent?
    @State private var busy = false
    @State private var notice: String?
    @State private var problem: String?
    private let previewHook: AccessConnectionHookState?

    init(
        connection: AccessConnectionDetail,
        overview: AccessOverview,
        identity: AccessHostIdentity,
        previewFallback: AccessHostBinding.Agent? = nil,
        previewHook: AccessConnectionHookState? = nil,
        previewNotice: String? = nil,
        changed: @escaping () async -> Void = {}
    ) {
        self.connection = connection
        self.changed = changed
        self.previewHook = previewHook
        _identity = State(initialValue: identity)
        _levels = State(initialValue: accessLevelsByName(overview))
        _fallback = State(initialValue: previewFallback)
        _notice = State(initialValue: previewNotice)
    }

    private var binding: AccessHostBinding? {
        identity.bindings.first { $0.connectionId == connection.id }
    }

    var body: some View {
        AccessFrame {
            AccessTopBar(title: String(localized: "Agent host")) { AccessBarButton(String(localized: "Back")) { dismiss() } }
        } content: {
            AccessScroll { if let binding { page(binding) } }.refreshable { await reload() }.disabled(busy)
        } footer: {
            // Pinned: a change near the end of a long page must not report where its reader cannot see it.
            if notice != nil || problem != nil {
                AccessFooter {
                    if let notice { AccessHostNotice(text: notice) }
                    AccessProblemText(text: problem, top: 0)
                }
            }
        }
        .overlay { if let fallback { fallbackDialog(fallback) } }
        .sheet(isPresented: $editing) {
            AccessHostBindingSheet(connection: connection, binding: binding, audiences: identity.audiences) {
                await reload()
                // Unbound, there is no host left to show.
                if binding == nil { dismiss() }
            }
        }
    }

    @ViewBuilder private func page(_ binding: AccessHostBinding) -> some View {
        AccessHeader(title: connection.name, subtitle: binding.issuer) {
            if binding.isExpired { AccessPill(text: String(localized: "Expired"), tone: .danger) }
        }
        if binding.isExpired {
            note(String(localized: """
            Nothing calls through this connection while it is expired. Its agents and defaults stand until it is removed; \
            you can still deny or remove agents and clear defaults.
            """))
        } else if let ceiling = connection.level?.name {
            note(String(localized: "Connection level: \(ceiling), the most any agent can read"))
        }
        Button(String(localized: "Edit host…")) { editing = true }.buttonStyle(AccessSecondaryButtonStyle()).padding(.top, 14)
        ForEach(binding.people) { person(binding, $0) }
        if !binding.isExpired {
            AccessHostNewAgentForm(levels: levels) { person, agent, levelId in
                await setLevel(binding, person: person, agent: agent, levelId: levelId)
            }
            if !levels.isEmpty {
                AccessHostNewDefaultForm(levels: levels) { person, levelId in
                    await setDefault(binding, person: person, levelId: levelId)
                }
            }
        }
        AccessConnectionHookSection(connectionId: connection.id, locked: binding.isExpired, preview: previewHook)
    }

    // MARK: People

    @ViewBuilder private func person(_ binding: AccessHostBinding, _ entry: AccessHostPerson) -> some View {
        AccessSectionHeading(entry.person)
        ForEach(Array(entry.agents.enumerated()), id: \.element.id) { index, agent in
            AccessRow(last: index == entry.agents.count - 1 && !entry.offersDefault) { agentRow(binding, agent) }
        }
        if entry.offersDefault {
            AccessRow(last: true) { defaultRow(binding, entry) }
        }
    }

    private func agentRow(_ binding: AccessHostBinding, _ agent: AccessHostBinding.Agent) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: agent.agent).scaledFont(size: 15, design: .monospaced).foregroundStyle(Theme.textPrimary)
            HStack(spacing: 16) {
                AccessHostLevelPicker(
                    label: String(localized: "Access level of \(agent.agent) acting for \(agent.person)"),
                    levels: binding.offeredLevels(levels, current: agent.levelId),
                    selection: agent.levelId.map { .level($0) } ?? .denied
                ) { choice in
                    Task { _ = await setLevel(binding, person: agent.person, agent: agent.agent, levelId: choice.levelId) }
                }
                Spacer(minLength: 0)
                Button { Task { await remove(agent) } } label: {
                    Text(String(localized: "Remove")).accessText(.label, color: Theme.danger).frame(minHeight: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Remove \(agent.agent)"))
            }
            if agent.beyondConnection == true { note(beyondConnection) }
        }
    }

    private func defaultRow(_ binding: AccessHostBinding, _ entry: AccessHostPerson) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(String(localized: "Default for other agents")).accessText(.rowTitle)
            AccessHostLevelPicker(
                label: String(localized: "Default for other agents acting for \(entry.person)"),
                levels: binding.offeredLevels(levels, current: entry.other?.levelId),
                selection: entry.other.map { .level($0.levelId) } ?? .denied
            ) { choice in
                Task { _ = await setDefault(binding, person: entry.person, levelId: choice.levelId) }
            }
            note(String(localized: """
            Any agent the host says acts for \(entry.person) gets this level unless it is named above. \
            Name an agent with No access to keep it out.
            """))
            if entry.other?.beyondConnection == true { note(beyondConnection) }
        }
    }

    private var beyondConnection: String {
        connection.level.map {
            String(localized: "Allows more than this connection's level “\($0.name)”. Calls get only what both allow.")
        } ?? String(localized: "Allows more than this connection's level. Calls get only what both allow.")
    }

    private func note(_ text: String) -> some View {
        Text(text).accessText(.rowSecondary, color: AccessUI.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func fallbackDialog(_ agent: AccessHostBinding.Agent) -> some View {
        AccessDialog(
            title: String(localized: "Use the default, or deny this agent?"),
            message: String(localized: """
            \(agent.person) has a default for other agents. Removing \(agent.agent) would give it that default.
            """),
            actions: [
                .init(title: String(localized: "Use the default")) {
                    fallback = nil
                    Task { await remove(agent, acceptingDefault: true) }
                },
                .init(
                    title: agent.levelId == nil ? String(localized: "Keep it denied") : String(localized: "Deny this agent"),
                    destructive: true
                ) {
                    fallback = nil
                    guard agent.levelId != nil, let binding else { return }
                    Task { _ = await setLevel(binding, person: agent.person, agent: agent.agent, levelId: nil) }
                },
            ]
        )
    }

    // MARK: Changes

    private func setLevel(_ binding: AccessHostBinding, person: String, agent: String, levelId: String?) async -> Bool {
        await change(fallback: String(localized: "The agent's access could not be saved.")) { client in
            try await client.setHostAgent(
                connectionId: binding.connectionId,
                person: person,
                agent: agent,
                levelId: levelId,
                stepUp: StepUpSystemBrowser.confirm
            )
            return levelId.map { String(localized: "\(agent) now gets “\(levelName($0))” for \(person).") }
                ?? String(localized: "\(agent) is denied any access for \(person).")
        }
    }

    private func setDefault(_ binding: AccessHostBinding, person: String, levelId: String?) async -> Bool {
        await change(fallback: String(localized: "The default could not be saved.")) { client in
            guard let levelId else {
                try await client.clearHostDefault(connectionId: binding.connectionId, person: person)
                return String(localized: "Other agents acting for \(person) now get no access.")
            }
            try await client.setHostDefault(
                connectionId: binding.connectionId,
                person: person,
                levelId: levelId,
                stepUp: StepUpSystemBrowser.confirm
            )
            return String(localized: "Other agents acting for \(person) now get “\(levelName(levelId))”.")
        }
    }

    private func remove(_ agent: AccessHostBinding.Agent, acceptingDefault: Bool = false) async {
        _ = await change(
            fallback: String(localized: "The agent could not be removed."),
            declined: { error in
                // The gateway keeps an agent whose removal would hand it the default until the owner says which is meant.
                guard accessRefusalCode(error) == "default-would-apply" else { return false }
                fallback = agent
                return true
            },
            perform: { client in
                try await client.removeHostAgent(id: agent.id, acceptingDefault: acceptingDefault, stepUp: StepUpSystemBrowser.confirm)
                return acceptingDefault
                    ? String(localized: "\(agent.agent) removed. It now gets the default for \(agent.person).")
                    : String(localized: "\(agent.agent) removed. It now gets no access for \(agent.person).")
            }
        )
    }

    private func levelName(_ id: String) -> String {
        levels.first { $0.id == id }?.name ?? ""
    }

    /// Runs one change, says what it did, and reads the hosts again either way.
    private func change(
        fallback message: String,
        declined: (GatewayClient.Error) -> Bool = { _ in false },
        perform: (AccessClient) async throws -> String
    ) async
        -> Bool {
        guard let client = store.access, !busy else { return false }
        busy = true
        defer { busy = false }
        notice = nil
        problem = nil
        var done = false
        do {
            notice = try await perform(client)
            done = true
        } catch {
            if let refusal = error as? GatewayClient.Error, declined(refusal) { return false }
            problem = accessActionFailure(error, known: AccessAgentHostCopy.agentRefusals, fallback: message)
        }
        await reload()
        return done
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

/// What a change just did.
struct AccessHostNotice: View {
    let text: String

    var body: some View {
        Text(text)
            .accessText(.rowSecondary, color: Theme.success)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What an agent may read: nothing chosen yet, nothing at all, or what a level allows.
enum AccessHostLevelChoice: Hashable {
    case unchosen, denied, level(String)

    var levelId: String? {
        guard case .level(let id) = self else { return nil }
        return id
    }
}

/// The level given to an agent, as a menu of the levels it can get.
struct AccessHostLevelPicker: View {
    let label: String
    let levels: [AccessLevelSummary]
    let selection: AccessHostLevelChoice
    /// A person's default already means no access until a level is chosen, so its form offers no such row.
    var offersDenied = true
    let choose: (AccessHostLevelChoice) -> Void

    private var title: String {
        switch selection {
        case .unchosen: String(localized: "Choose a level")
        case .denied: String(localized: "No access")
        case .level(let id): levels.first { $0.id == id }?.name ?? "–"
        }
    }

    var body: some View {
        Menu {
            Picker(label, selection: Binding(get: { selection }, set: { if $0 != selection { choose($0) } })) {
                if offersDenied { Text(String(localized: "No access")).tag(AccessHostLevelChoice.denied) }
                ForEach(levels) { Text($0.name).tag(AccessHostLevelChoice.level($0.id)) }
            }
        } label: {
            HStack(spacing: 6) {
                Text(title).accessText(.label, color: Theme.accent).multilineTextAlignment(.leading)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.accent)
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .accessibilityLabel(label)
        .accessibilityValue(title)
    }
}

/// Names an agent before it calls: a level for it, or no access.
@available(iOS 17.0, *)
struct AccessHostNewAgentForm: View {
    let levels: [AccessLevelSummary]
    let save: (_ person: String, _ agent: String, _ levelId: String?) async -> Bool
    @State private var person = ""
    @State private var agent = ""
    @State private var choice = AccessHostLevelChoice.unchosen

    private var name: String? {
        accessHostAgentName(agent)
    }

    private var typedPerson: String {
        person.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        AccessSectionHeading(String(localized: "Name an agent"))
        VStack(alignment: .leading, spacing: 10) {
            AccessHostField(label: String(localized: "Person the agent acts for"), placeholder: "person@example.com", text: $person)
            AccessHostField(label: String(localized: "Agent"), placeholder: "instance:researcher-1", text: $agent)
            if !agent.isEmpty, name == nil {
                AccessProblemText(
                    text: String(localized: "An agent is instance: then a letter, followed by letters, digits or hyphens."),
                    top: 0
                )
            }
            AccessHostLevelPicker(
                label: String(localized: "Access level for that agent"),
                levels: levels,
                selection: choice
            ) { choice = $0 }
            Button(String(localized: "Save")) {
                guard let name else { return }
                Task {
                    guard await save(typedPerson, name, choice.levelId) else { return }
                    agent = ""
                    choice = .unchosen
                }
            }
            .buttonStyle(AccessSecondaryButtonStyle())
            .disabled(typedPerson.isEmpty || name == nil || choice == .unchosen)
        }
    }
}

/// Sets the default of a person no agent is listed for yet.
@available(iOS 17.0, *)
struct AccessHostNewDefaultForm: View {
    let levels: [AccessLevelSummary]
    let save: (_ person: String, _ levelId: String) async -> Bool
    @State private var person = ""
    @State private var choice = AccessHostLevelChoice.unchosen

    var body: some View {
        AccessSectionHeading(String(localized: "Default for another person"))
        VStack(alignment: .leading, spacing: 10) {
            AccessHostField(label: String(localized: "Default for another person"), placeholder: "person@example.com", text: $person)
            AccessHostLevelPicker(
                label: String(localized: "Access level for that person's other agents"),
                levels: levels,
                selection: choice,
                offersDenied: false
            ) { choice = $0 }
            Button(String(localized: "Set default")) {
                guard let levelId = choice.levelId else { return }
                Task {
                    guard await save(person.trimmingCharacters(in: .whitespacesAndNewlines), levelId) else { return }
                    person = ""
                    choice = .unchosen
                }
            }
            .buttonStyle(AccessSecondaryButtonStyle())
            .disabled(!accessIsPersonEmail(person) || choice.levelId == nil)
        }
    }
}

/// A field for an address or an id, typed as it is.
@available(iOS 17.0, *)
struct AccessHostField: View {
    let label: String
    let placeholder: String
    @Binding var text: String
    var keyboard = UIKeyboardType.emailAddress

    var body: some View {
        TextField(label, text: $text, prompt: Text(verbatim: placeholder).foregroundStyle(AccessUI.muted))
            .keyboardType(keyboard)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .modifier(AccessFieldChrome())
    }
}
#endif
