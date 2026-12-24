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
        AccessFrame {
            AccessTopBar(title: String(localized: "Rename")) { AccessBarButton(String(localized: "Cancel")) { dismiss() } }
        } content: {
            AccessScroll {
                TextField(
                    AccessConnectionCopy.nameLabel,
                    text: $name,
                    prompt: Text(AccessConnectionCopy.nameLabel).foregroundStyle(AccessUI.secondary)
                )
                .submitLabel(.done)
                .modifier(AccessFieldChrome())
                .onChange(of: name) { name = accessConnectionClampedName(name) }
                AccessProblemText(text: trimmed == nil ? AccessConnectionCopy.nameEmpty : problem)
            }
        } footer: {
            AccessFooter {
                Button(saving ? String(localized: "Saving…") : String(localized: "Save")) { Task { await save() } }
                    .buttonStyle(AccessPrimaryButtonStyle())
                    .disabled(saving || trimmed == nil || trimmed == connection.name)
            }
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
        AccessFrame {
            AccessTopBar(title: connection.name) { AccessBarButton(String(localized: "Cancel")) { dismiss() } }
        } content: {
            AccessScroll {
                AccessHeader(title: String(localized: "Move to another access level"), subtitle: AccessConnectionCopy.levelHelper)
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(levels) { level in
                        AccessLevelChoiceCard(level: level, selected: chosen?.id == level.id) { choice = .level(level.id) }
                    }
                    AccessOptionCard(title: AccessConnectionCopy.newLevel, selected: choice == .new).onTapGesture { choice = .new }
                    if choice == .new { AccessLevelNameField(name: $newName, problem: nameProblem) }
                }
                if let outcome {
                    Text(outcome).accessText(.rowSecondary, color: AccessUI.secondary).padding(.top, 16)
                }
                AccessProblemText(text: problem)
            }
            .disabled(saving)
        } footer: {
            AccessFooter {
                Button(saving ? String(localized: "Moving…") : String(localized: "Move")) { Task { await move() } }
                    .buttonStyle(AccessPrimaryButtonStyle())
                    .disabled(saving || nameProblem != nil || (choice != .new && chosen == nil))
            }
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

/// An access level to pick, with what it allows.
@available(iOS 17.0, *)
struct AccessLevelChoiceCard: View {
    let level: AccessLevelSummary
    let selected: Bool
    let select: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: AccessUI.iconGap) {
            AccessControlMark(kind: .radio, selected: selected)
            VStack(alignment: .leading, spacing: 8) {
                Text(level.name).accessText(.cardTitle).fixedSize(horizontal: false, vertical: true)
                AccessCapabilityPills(holdings: accessCapabilityHoldings(rules: level.rules))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(AccessUI.cardPadding)
        .background(AccessUI.surface, in: .rect(cornerRadius: AccessUI.cardRadius))
        .overlay {
            if selected { RoundedRectangle(cornerRadius: AccessUI.cardRadius).strokeBorder(Theme.accent, lineWidth: 1.5) }
        }
        .contentShape(.rect(cornerRadius: AccessUI.cardRadius))
        .onTapGesture(perform: select)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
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
        AccessFrame {
            AccessTopBar(title: name) { AccessBarButton(String(localized: "Cancel")) { dismiss() } }
        } content: {
            AccessScroll {
                AccessHeader(title: AccessConnectionCopy.levelSection, subtitle: String(localized: """
                An integration reads your data only through its access level: the sources its answers may use and the privacy \
                policy that reviews them.
                """))
                if overview != nil {
                    if let current, !offered.contains(where: { $0.id == current }) {
                        AccessBanner(message: String(localized: """
                        Its access level is gone or can no longer answer, so this integration's questions are refused.
                        """))
                    }
                    VStack(spacing: 10) {
                        ForEach(offered) { level in
                            AccessLevelChoiceCard(level: level, selected: selected == level.id) { selected = level.id }
                        }
                        AccessOptionCard(
                            title: String(localized: "No access level — questions refused"),
                            selected: selected == nil
                        )
                        .onTapGesture { selected = nil }
                    }
                } else if problem == nil {
                    LoadingSkeleton(style: .cards, label: String(localized: "Loading access…"))
                }
                AccessProblemText(text: problem)
            }
            .disabled(saving)
        } footer: {
            AccessFooter {
                Button(saving ? String(localized: "Saving…") : String(localized: "Save")) { Task { await save() } }
                    .buttonStyle(AccessPrimaryButtonStyle())
                    .disabled(saving || overview == nil || selected == current)
            }
        }
        .task { if overview == nil { await load() } }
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
