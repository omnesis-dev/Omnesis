// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the owner is changing on an agent host.
enum AccessHostChange: Identifiable {
    /// One agent's level for a person: one already named, or, without an agent, one the owner names now.
    case agent(person: AccessHostPerson?, AccessHostBinding.Agent?)
    /// What a person's other agents get. Without a person, the owner names one now.
    case fallback(person: String?, levelId: String?)

    var id: String {
        switch self {
        case .agent(_, let agent): "agent:" + (agent?.id ?? "new")
        case .fallback(let person, _): "default:" + (person ?? "new")
        }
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

/// Chooses the access level of one agent, or of a person's other agents, and removes an agent.
@available(iOS 17.0, *)
struct AccessHostChangeSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let change: AccessHostChange
    let binding: AccessHostBinding
    let levels: [AccessLevelSummary]
    /// Says on the page what was done, and reads the host again.
    let done: (String) async -> Void
    @State private var person: String
    @State private var agent: String
    @State private var choice: AccessHostLevelChoice
    @State private var removing = false
    /// The gateway says a default would take over, which this phone had not read yet.
    @State private var defaultApplies = false
    @State private var busy = false
    @State private var problem: String?
    private let original: AccessHostLevelChoice

    init(
        change: AccessHostChange,
        binding: AccessHostBinding,
        levels: [AccessLevelSummary],
        done: @escaping (String) async -> Void
    ) {
        self.change = change
        self.binding = binding
        self.levels = levels
        self.done = done
        var person = ""
        var agent = ""
        let choice: AccessHostLevelChoice
        switch change {
        case .agent(_, let named?):
            person = named.person
            agent = named.agent
            choice = named.levelId.map { .level($0) } ?? .denied
        case .fallback(let known?, let levelId):
            person = known
            choice = levelId.map { .level($0) } ?? .denied
        case .agent, .fallback: choice = .unchosen
        }
        original = choice
        _person = State(initialValue: person)
        _agent = State(initialValue: agent)
        _choice = State(initialValue: choice)
    }

    private var existing: AccessHostBinding.Agent? {
        guard case .agent(_, let agent) = change else { return nil }
        return agent
    }

    private var isAgent: Bool {
        if case .agent = change { true } else { false }
    }

    private var isNew: Bool {
        original == .unchosen
    }

    private var typedPerson: String {
        person.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var ready: Bool {
        guard choice != .unchosen, choice != original else { return false }
        return isAgent ? !typedPerson.isEmpty && accessHostAgentName(agent) != nil : !isNew || accessIsPersonEmail(person)
    }

    /// The level the agent would get once it is no longer named.
    private var fallbackLevel: String? {
        guard case .agent(let person?, _) = change, let other = person.other else { return nil }
        return levels.first { $0.id == other.levelId }?.name
    }

    private var title: String {
        if isAgent { return existing.map { accessHostAgentShortName($0.agent) } ?? String(localized: "Name an agent") }
        return isNew ? String(localized: "Default for another person") : String(localized: "Default for other agents")
    }

    var body: some View {
        GroupedSheet(
            title: existing == nil || !isAgent ? title : String(localized: "Agent"),
            confirm: .init(title: String(localized: "Save"), enabled: ready) { Task { await save() } },
            busy: busy
        ) {
            if let problem { Section { AccessProblemRow(text: problem) }.groupedRows() }
            if isNew { naming } else { about }
            access
            if existing != nil { removal }
        }
    }

    private var about: some View {
        Section {
            PageHeader(
                title: isAgent ? title : person,
                detail: isAgent
                    ? String(localized: "Acting for \(person)")
                    : String(localized: """
                    Any agent the host says acts for \(person) gets this level unless it is named. \
                    Name an agent with No access to keep it out.
                    """)
            )
        }
    }

    private var naming: some View {
        Section {
            field(isAgent ? String(localized: "Person the agent acts for") : String(localized: "Person"), "person@example.com", $person)
            if isAgent { field(String(localized: "Agent"), "researcher-1", $agent) }
        } header: {
            Text(isAgent ? String(localized: "Agent") : String(localized: "Person"))
        } footer: {
            if isAgent {
                Text(String(localized: "The person's email address, then the agent's id on the host: letters, digits and hyphens."))
            } else {
                Text(String(localized: "The person's email address. Agents acting for them get this level unless they are named."))
            }
        }
        .groupedRows()
    }

    private func field(_ label: String, _ placeholder: String, _ text: Binding<String>) -> some View {
        TextField(label, text: text, prompt: Text(verbatim: placeholder))
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
    }

    private var access: some View {
        Section(AccessConnectionCopy.levelSection) {
            // A new default already means no access until a level is chosen.
            if isAgent || !isNew {
                GroupedChoice(selected: choice == .denied) { choice = .denied } label: {
                    GroupedRow(title: String(localized: "No access"))
                }
            }
            ForEach(binding.offeredLevels(levels, current: original.levelId)) { level in
                GroupedChoice(selected: choice == .level(level.id)) { choice = .level(level.id) } label: {
                    AccessLevelSummaryLabel(level: level)
                }
            }
        }
        .groupedRows()
    }

    private var removal: some View {
        Section {
            Button(String(localized: "Remove agent…"), role: .destructive) { removing = true }
                .accessibilityIdentifier("access.host.remove")
                .confirmationDialog(
                    String(localized: "Remove \(title)?"), isPresented: $removing, titleVisibility: .visible
                ) {
                    if fallbackLevel == nil, !defaultApplies {
                        Button(String(localized: "Remove agent"), role: .destructive) { Task { await remove(acceptingDefault: false) } }
                    } else {
                        Button(String(localized: "Remove and use the default")) { Task { await remove(acceptingDefault: true) } }
                        if existing?.levelId != nil {
                            Button(String(localized: "Deny this agent"), role: .destructive) {
                                choice = .denied
                                Task { await save() }
                            }
                        }
                    }
                    Button(String(localized: "Cancel"), role: .cancel) {}
                } message: {
                    Text(removalConsequence)
                }
        } footer: {
            Text(String(localized: "Removing it takes it off this list. The host can still name it again."))
        }
        .groupedRows()
    }

    private var removalConsequence: String {
        if let fallbackLevel { return String(localized: "It would then get the default for \(person), “\(fallbackLevel)”.") }
        return defaultApplies
            ? String(localized: "It would then get the default for \(person).")
            : String(localized: "It then gets no access for \(person).")
    }

    // MARK: Changes

    private func save() async {
        guard choice != .unchosen else { return }
        let levelId = choice.levelId
        let level = levelId.flatMap { id in levels.first { $0.id == id }?.name } ?? ""
        if isAgent {
            guard let name = accessHostAgentName(agent) else { return }
            let short = accessHostAgentShortName(name)
            await run(String(localized: "The agent's access could not be saved.")) { client in
                try await client.setHostAgent(
                    connectionId: binding.connectionId,
                    person: typedPerson,
                    agent: name,
                    levelId: levelId,
                    stepUp: StepUpSystemBrowser.confirm
                )
                return levelId == nil
                    ? String(localized: "\(short) is denied any access for \(typedPerson).")
                    : String(localized: "\(short) now gets “\(level)” for \(typedPerson).")
            }
        } else {
            await run(String(localized: "The default could not be saved.")) { client in
                guard let levelId else {
                    try await client.clearHostDefault(connectionId: binding.connectionId, person: typedPerson)
                    return String(localized: "Other agents acting for \(typedPerson) now get no access.")
                }
                try await client.setHostDefault(
                    connectionId: binding.connectionId,
                    person: typedPerson,
                    levelId: levelId,
                    stepUp: StepUpSystemBrowser.confirm
                )
                return String(localized: "Other agents acting for \(typedPerson) now get “\(level)”.")
            }
        }
    }

    private func remove(acceptingDefault: Bool) async {
        guard let existing else { return }
        await run(String(localized: "The agent could not be removed.")) { client in
            try await client.removeHostAgent(id: existing.id, acceptingDefault: acceptingDefault, stepUp: StepUpSystemBrowser.confirm)
            return acceptingDefault
                ? String(localized: "\(title) removed. It now gets the default for \(person).")
                : String(localized: "\(title) removed. It now gets no access for \(person).")
        }
    }

    private func run(_ fallback: String, _ perform: (AccessClient) async throws -> String) async {
        guard let client = store.access, !busy else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            let said = try await perform(client)
            await done(said)
            dismiss()
        } catch {
            // The gateway keeps an agent whose removal would hand it a default until the owner says which is meant.
            if let refusal = error as? GatewayClient.Error, accessRefusalCode(refusal) == "default-would-apply" {
                defaultApplies = true
                removing = true
                return
            }
            problem = accessActionFailure(error, known: AccessAgentHostCopy.agentRefusals, fallback: fallback)
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("One agent of a host") {
    let person = PreviewMocks.accessHosts().bindings[0].people[1]
    AccessHostChangeSheet(
        change: .agent(person: person, person.agents[0]),
        binding: PreviewMocks.accessHosts().bindings[0],
        levels: PreviewMocks.accessCanonicalOverview.levels
    ) { _ in }
        .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Name an agent") {
    AccessHostChangeSheet(
        change: .agent(person: nil, nil),
        binding: PreviewMocks.accessHosts().bindings[0],
        levels: PreviewMocks.accessCanonicalOverview.levels
    ) { _ in }
        .environment(AppStore.preview())
}
#endif
#endif
