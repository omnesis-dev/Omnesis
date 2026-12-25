// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
struct AccessRenameConnectionSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let connection: AccessConnectionDetail
    let saved: () async -> Void
    @State private var name: String
    @State private var saving = false
    @State private var problem: String?

    init(connection: AccessConnectionDetail, saved: @escaping () async -> Void) {
        self.connection = connection
        self.saved = saved
        _name = State(initialValue: connection.name)
    }

    private var trimmed: String? {
        accessConnectionTrimmedName(name)
    }

    var body: some View {
        GroupedSheet(
            title: String(localized: "Rename"),
            confirm: .init(
                title: String(localized: "Save"), enabled: trimmed != nil && trimmed != connection.name
            ) { Task { await save() } },
            busy: saving,
            detents: [.medium, .large]
        ) {
            Section {
                TextField(AccessConnectionCopy.nameLabel, text: $name)
                    .submitLabel(.done)
                    .onChange(of: name) { name = accessConnectionClampedName(name) }
                    .joinedBelow(trimmed == nil || problem != nil)
                AccessProblemRow(text: trimmed == nil ? AccessConnectionCopy.nameEmpty : problem).joinedAbove()
            }
            .groupedRows()
        }
    }

    private func save() async {
        guard let client = store.access, let trimmed, !saving else { return }
        saving = true
        defer { saving = false }
        do {
            try await client.renameConnection(id: connection.id, name: trimmed)
            await saved()
            dismiss()
        } catch {
            problem = accessActionFailure(
                error,
                known: ["not-found": AccessConnectionManagementCopy.gone],
                fallback: AccessConnectionManagementCopy.renameFailed
            )
        }
    }
}

/// Moves a connection to another access level, or onto a new one that keeps the permissions it has now.
@available(iOS 17.0, *)
struct AccessMoveConnectionSheet: View {
    private enum Choice: Equatable { case level(String), new }

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let moved: () async -> Void
    @State private var connection: AccessConnectionDetail
    @State private var overview: AccessOverview
    @State private var choice: Choice?
    @State private var newName: String
    @State private var saving = false
    @State private var problem: String?

    init(
        connection: AccessConnectionDetail,
        overview: AccessOverview,
        previewLevelId: String? = nil,
        moved: @escaping () async -> Void
    ) {
        self.moved = moved
        _connection = State(initialValue: connection)
        _overview = State(initialValue: overview)
        _newName = State(initialValue: accessFreeLevelName(connection.name, levels: overview.levels))
        _choice = State(initialValue: previewLevelId.map { .level($0) }
            ?? (overview.levels.contains { $0.id != connection.level?.id } ? nil : .new))
    }

    private var levels: [AccessLevelSummary] {
        accessLevelsByName(overview).filter { $0.id != connection.level?.id }
    }

    private var chosen: AccessLevelSummary? {
        guard case .level(let id) = choice else { return nil }
        return levels.first { $0.id == id }
    }

    private var nameProblem: String? {
        choice == .new ? accessLevelNameProblem(newName, id: "new", levels: overview.levels) : nil
    }

    var body: some View {
        GroupedSheet(
            title: String(localized: "Access level"),
            confirm: .init(
                title: String(localized: "Move"), enabled: nameProblem == nil && (choice == .new || chosen != nil)
            ) { Task { await move() } },
            busy: saving
        ) {
            Section {
                PageHeader(title: connection.name, detail: AccessConnectionCopy.levelHelper)
            }
            if let problem { Section { AccessProblemRow(text: problem) }.groupedRows() }
            Section {
                ForEach(levels) { level in
                    GroupedChoice(selected: chosen?.id == level.id) { choice = .level(level.id) } label: {
                        AccessLevelSummaryLabel(level: level)
                    }
                }
                GroupedChoice(selected: choice == .new) { choice = .new } label: { GroupedRow(title: AccessConnectionCopy.newLevel) }
                if choice == .new {
                    TextField(AccessConnectionCopy.levelNameLabel, text: $newName)
                        .submitLabel(.done)
                        .accessibilityIdentifier("access-level-name")
                        .joinedBelow(nameProblem != nil)
                    AccessProblemRow(text: nameProblem).joinedAbove()
                }
            } header: {
                Text(String(localized: "Move to another access level"))
            } footer: {
                if let outcome { Text(outcome) }
            }
            .groupedRows()
        }
    }

    private var outcome: String? {
        if let chosen { return String(localized: "\(connection.name) will get the permissions of \(chosen.name).") }
        return choice == .new
            ? String(localized: "“\(connection.name)” will keep its current permissions on the new access level.")
            : nil
    }

    private func move() async {
        guard let client = store.access, !saving else { return }
        let target: AccessLevelTarget
        if let chosen {
            target = .existing(id: chosen.id, revision: chosen.revision)
        } else if choice == .new, let name = accessConnectionTrimmedName(newName) {
            target = .new(name: name)
        } else { return }
        saving = true
        problem = nil
        defer { saving = false }
        do {
            try await client.moveConnection(id: connection.id, to: target, expectedGrantRevision: connection.grant.revision)
            await moved()
            dismiss()
        } catch {
            problem = accessActionFailure(
                error,
                known: AccessConnectionManagementCopy.moveRefusals,
                fallback: AccessConnectionManagementCopy.moveFailed
            )
            // A refusal can mean the choices moved: the next try goes out on what is there now.
            await refresh(client)
        }
    }

    private func refresh(_ client: AccessClient) async {
        guard let fresh = try? await client.overview(), client.isCurrent(store.access) else { return }
        overview = fresh
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        if let current = AccessConnectionDetail(id: connection.id, overview: fresh, nowMillis: now) { connection = current }
    }
}

/// Confirms the end of a connection, and asks whether the level it leaves unused goes with it.
@available(iOS 17.0, *)
struct AccessRemoveConnectionSheet: View {
    @Environment(\.dismiss) private var dismiss
    let connection: AccessConnectionDetail
    /// The level nothing else would use.
    let level: AccessLevelSummary?
    let remove: (AccessLevelSummary?) async -> Void
    @State private var deletesLevel = false

    var body: some View {
        GroupedSheet(title: "", detents: [.medium, .large]) {
            Section {
                PageHeader(
                    title: String(localized: "Remove “\(connection.name)”?"),
                    detail: String(localized: "Its sign-in stops working immediately.")
                )
            }
            if let level {
                Section {
                    Toggle(String(localized: "Also delete the access level “\(level.name)”"), isOn: $deletesLevel).tint(Theme.accent)
                } footer: {
                    Text(String(localized: "Nothing else uses it. Keep it to connect another assistant with the same access."))
                }
                .groupedRows()
            }
            Section {
                Button(String(localized: "Remove connection"), role: .destructive) {
                    dismiss()
                    Task { await remove(deletesLevel ? level : nil) }
                }
                .accessibilityIdentifier("access.connection.remove.confirm")
            }
            .groupedRows()
        }
    }
}

/// Why something was not done, on its own row; nothing when there is no reason to give.
@available(iOS 17.0, *)
struct AccessProblemRow: View {
    let text: String?

    var body: some View {
        if let text { GatewaySettingsNote(text: text, symbol: "exclamationmark.triangle.fill", tint: Theme.danger) }
    }
}

/// The access level an integration's questions are answered under. Without one they are refused.
@available(iOS 17.0, *)
struct AccessIntegrationLevelSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let deviceId: String
    let name: String
    /// Nil until the levels are read.
    @State private var overview: AccessOverview?
    @State private var current: String?
    @State private var selected: String?
    @State private var saving = false
    @State private var problem: String?
    /// A revoked integration can only be taken off its level.
    let onlyRemoves: Bool
    let saved: () async -> Void

    init(
        deviceId: String,
        name: String,
        levelId: String?,
        overview: AccessOverview? = nil,
        onlyRemoves: Bool = false,
        saved: @escaping () async -> Void = {}
    ) {
        self.deviceId = deviceId
        self.name = name
        self.onlyRemoves = onlyRemoves
        self.saved = saved
        _overview = State(initialValue: overview)
        _current = State(initialValue: levelId)
        _selected = State(initialValue: levelId)
    }

    private var offered: [AccessLevelSummary] {
        guard let overview else { return [] }
        return accessLevelsForIntegrations(overview).filter { !onlyRemoves || $0.id == current }
    }

    var body: some View {
        GroupedSheet(
            title: AccessConnectionCopy.levelSection,
            confirm: .init(title: String(localized: "Save"), enabled: overview != nil && selected != current) { Task { await save() } },
            busy: saving
        ) {
            Section {
                PageHeader(title: name, detail: String(localized: """
                An integration reads your data only through its access level: the sources its answers may use and the privacy \
                policy that reviews them.
                """))
            }
            if let refusal { Section { AccessProblemRow(text: refusal) }.groupedRows() }
            Section {
                if overview != nil {
                    ForEach(offered) { level in
                        GroupedChoice(selected: selected == level.id) { selected = level.id } label: {
                            AccessLevelSummaryLabel(level: level)
                        }
                    }
                    GroupedChoice(selected: selected == nil) { selected = nil } label: {
                        GroupedRow(title: String(localized: "No access level"), caption: String(localized: "Its questions are refused."))
                    }
                } else if problem == nil {
                    GatewaySettingsWaitingRow(text: String(localized: "Loading access…"))
                }
            }
            .groupedRows()
        }
        .task { if overview == nil { await load() } }
    }

    /// Why the last save failed, else that the level it is on answers nothing.
    private var refusal: String? {
        if let problem { return problem }
        guard overview != nil, let current, !offered.contains(where: { $0.id == current }) else { return nil }
        return String(localized: "Its access level is gone or can no longer answer, so this integration's questions are refused.")
    }

    private func load() async {
        guard let client = store.access else { return }
        do {
            overview = try await client.overview()
        } catch {
            problem = accessActionFailure(error, fallback: String(localized: "The access levels could not be loaded."))
        }
    }

    private func save() async {
        guard let client = store.access, !saving else { return }
        saving = true
        problem = nil
        defer { saving = false }
        do {
            try await client.setIntegrationLevel(
                deviceId: deviceId,
                level: offered.first { $0.id == selected },
                stepUp: StepUpSystemBrowser.confirm
            )
            await saved()
            dismiss()
        } catch {
            problem = accessActionFailure(
                error,
                known: AccessConnectionManagementCopy.integrationRefusals,
                fallback: AccessConnectionManagementCopy.levelSaveFailed
            )
            await load()
        }
    }
}
#endif
