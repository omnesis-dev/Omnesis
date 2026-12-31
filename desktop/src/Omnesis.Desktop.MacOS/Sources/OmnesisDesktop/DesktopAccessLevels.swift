// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopLevelSelection: Identifiable {
    let id = UUID()
    let level: AccessLevelSummary?
    let overview: AccessOverview
}

/// Expired connections stay visible. Only live connections and integrations keep a level in use.
struct DesktopAccessGroups {
    struct Group: Identifiable {
        let level: AccessLevelSummary
        let connections: [DesktopAssistantEntry]
        var id: String { level.id }
        var canDelete: Bool {
            level.connectionCount == 0 && (level.devices ?? []).isEmpty && connections.allSatisfy { $0.state == .ended }
        }
    }

    let groups: [Group]
    let others: [DesktopAssistantEntry]

    init(levels: [AccessLevelSummary], entries: [DesktopAssistantEntry]) {
        let byLevel = Dictionary(grouping: entries, by: \.levelId)
        let known = Set(levels.map(\.id))
        groups = levels.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            .map { Group(level: $0, connections: byLevel[$0.id] ?? []) }
        others = entries.filter { $0.levelId.map(known.contains) != true }
    }
}

/// Use the same terms when previewing a move as on the destination card.
struct DesktopLevelTerms: View {
    let draft: DesktopGrantDraft
    let overview: AccessOverview

    init(level: AccessLevelSummary, overview: AccessOverview) {
        self.init(draft: DesktopGrantDraft(rules: level.rules, fallbackPolicyFamilyId: overview.defaultPolicyFamilyId ?? ""), overview: overview)
    }

    init(draft: DesktopGrantDraft, overview: AccessOverview) {
        self.draft = draft
        self.overview = overview
    }

    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
            term("Answers", draft.answer.map { answer in
                let policy = overview.policyFamilies.first { $0.id == answer.policyFamilyId }?.name ?? "Privacy policy"
                return (answer.reviewed ? "Reviewed by \(policy)" : "Without review") + " · " +
                    sources(answer.sources, filters: answer.filters)
            })
            term("Originals", draft.direct.map { sources($0, filters: draft.directFilters) })
            term("Add notes", draft.notes ? "Allowed" : nil)
        }
        .font(DesktopDesignTokens.Typography.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesktopDesignTokens.Space.medium)
    }

    private func term(_ title: String, _ value: String?) -> some View {
        GridRow(alignment: .top) {
            Text(title).foregroundStyle(DesktopTheme.secondary)
            Label(value ?? "Blocked", systemImage: value == nil ? "minus" : "checkmark")
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func sources(_ boundary: AccessSourceBoundary, filters: DesktopGrantDraft.Filters) -> String {
        let count = boundary.sourceIds.count
        let listed = count == 1 ? "1 source" : "\(count) sources"
        let scope = boundary.readsEverySource ? "All sources" : boundary.allowsFutureSources ? "All except \(listed)" : listed
        return filters.policies.isEmpty ? scope : scope + " · Filtered"
    }
}

struct DesktopAccessLevels<Row: View>: View {
    let overview: AccessOverview
    let entries: [DesktopAssistantEntry]
    let context: DesktopAPIContext?
    let reload: () -> Void
    let edit: (AccessLevelSummary?) -> Void
    @ViewBuilder var row: (DesktopAssistantEntry) -> Row
    @State private var deleting: AccessLevelSummary?
    @State private var renaming: AccessLevelSummary?
    @State private var newName = ""
    @StateObject private var runner = DesktopActionRunner()

    var body: some View {
        let grouped = DesktopAccessGroups(levels: overview.levels, entries: entries)
        DesktopSection(title: "Access levels") {
            HStack {
                Text("Each level sets the permissions for all connections listed under it.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button("New Access Level…") { edit(nil) }
                    .buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("access-level-create")
            }
            if entries.isEmpty {
                Text("No assistants connected yet. Connect one, such as ChatGPT or Claude, and choose what it may use from your library.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(grouped.groups) { group in card(group) }
            if !grouped.others.isEmpty {
                Text("Other connections").font(DesktopDesignTokens.Typography.section)
                DesktopRowList(items: grouped.others, row: row)
            }
        }
        .alert("Rename access level", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { level in
            TextField("Access level name", text: $newName)
            Button("Rename") { change(level, name: newName.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .disabled(accessLevelNameProblem(newName, id: level.id, levels: overview.levels) != nil)
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog(
            "Delete the access level “\(deleting?.name ?? "")”?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible, presenting: deleting
        ) { level in
            Button("Delete Access Level", role: .destructive) { change(level, name: nil) }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func card(_ group: DesktopAccessGroups.Group) -> some View {
        let level = group.level
        return DesktopRowGroup {
            DesktopListRow(title: level.name, detail: DesktopLevelEditor.usage(level)) {
                if runner.isWorking(level.id) { DesktopActivityIndicator() }
                Button("Edit Level…") { edit(level) }
                    .buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("access-level-\(level.id)")
                DesktopRowMenu(label: "Actions for access level \(level.name)") {
                    Button("Rename Level…") {
                        newName = level.name
                        renaming = level
                    }
                    Button("Delete Level…", role: .destructive) { deleting = level }.disabled(!group.canDelete)
                }
            }.disabled(runner.isWorking(level.id))
            if case .failed(let message) = runner.phase(level.id) { DesktopInlineFailure(message: message) }
            DesktopRowSeparator()
            DesktopLevelTerms(level: level, overview: overview)
            ForEach(group.connections) { entry in
                DesktopRowSeparator()
                row(entry)
            }
            ForEach(level.devices ?? []) { device in
                DesktopRowSeparator()
                DesktopListRow(title: device.name, detail: "Paired integration", art: DesktopIdentityArt(symbol: "desktopcomputer"))
            }
        }
    }

    private func change(_ level: AccessLevelSummary, name: String?) {
        guard let context else { return }
        runner.run(level.id) {
            do {
                try await context.perform { (api: DesktopAPI) async throws in
                    let path = "admin/access/levels/\(try pathPart(level.id))"
                    if let name {
                        try await api.ownerMutate("PATCH", path, body: ["name": name, "expectedRevision": level.revision])
                    } else {
                        try await api.ownerMutate("DELETE", path)
                    }
                }
                reload()
            } catch {
                throw DesktopAssistantPermissions.refusal(error, fallback: "Couldn’t update this level. Try again.")
            }
        }
    }
}

extension DesktopAssistantPermissions {
    func saveLevel(name: String, context: DesktopAPIContext) async throws {
        guard principalId == nil, let overview else { throw CancellationError() }
        if let reason = accessLevelNameProblem(name, id: levelId, levels: overview.levels) ?? problem {
            throw DesktopAPIError.message(reason)
        }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let edited = draft
        let saved = original
        do {
            try await context.perform { [standaloneLevel] (api: DesktopAPI) async throws in
                if let level = standaloneLevel {
                    var body = try edited.updateBody(levelId: level.id, revision: level.revision, saved: saved)
                    body["name"] = trimmed
                    try await api.ownerMutate("PATCH", "admin/access/levels/\(pathPart(level.id))", body: body)
                } else {
                    let rules = try JSONSerialization.jsonObject(with: JSONEncoder().encode(edited.rules))
                    try await api.ownerMutate("POST", "admin/access/levels", body: ["name": trimmed, "rules": rules])
                }
            }
        } catch {
            throw Self.refusal(error, fallback: "Couldn’t save this access level. Reopen it to check for changes.")
        }
    }
}

struct DesktopLevelEditor: View {
    let selection: DesktopLevelSelection
    let context: DesktopAPIContext?
    let reload: () async -> Void
    @State private var model: DesktopAssistantPermissions
    @State private var name: String
    @State private var models = DesktopAnswerModelProbe()
    @State private var saving = false
    @State private var failure: String?
    @State private var reviewing = false
    @State private var reviewPage = UUID()
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.desktopLibraryNavigator) private var navigator

    @MainActor init(selection: DesktopLevelSelection, context: DesktopAPIContext?, reload: @escaping () async -> Void) {
        self.selection = selection
        self.context = context
        self.reload = reload
        _name = State(initialValue: selection.level?.name ?? "")
        _model = State(initialValue: DesktopAssistantPermissions(level: selection.level, overview: selection.overview))
    }

    static func usage(_ level: AccessLevelSummary) -> String {
        let count = level.connectionCount + (level.devices?.count ?? 0)
        return count == 0 ? "Not in use" : count == 1 ? "Used by one connection" : "Used by \(count) connections"
    }

    private var problem: String? {
        accessLevelNameProblem(name, id: model.levelId, levels: selection.overview.levels) ?? model.problem
    }

    var body: some View {
        DesktopPage(
            title: selection.level?.name ?? "New access level",
            subtitle: "Choose what assistants and integrations can use.",
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            TextField("Access level name", text: $name).desktopField()
                .accessibilityIdentifier("access-level-name")
            DesktopAssistantPermissionsEditor(
                model: model, watchesAvailable: store.approvals.features.watches || model.original.answer.map { $0.watches != .off } == true,
                noModel: models.hasAnswerModel == false, context: context
            )
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { actions }
        .frame(minHeight: 0, maxHeight: .infinity)
        .disabled(saving)
        .task(id: context?.id) { await models.load(context) }
        .onChange(of: context?.id) { dismiss() }
        .desktopPage(isPresented: $reviewing, key: reviewPage) {
            if let level = selection.level {
                DesktopLevelReviewView(
                    model: model, level: level, name: name.trimmingCharacters(in: .whitespacesAndNewlines), context: context
                ) {
                    await reload()
                    guard navigator?.closeWithOpener(id: reviewPage) != true else { return }
                    reviewing = false
                    dismiss()
                }.environment(store)
            }
        }
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if let level = selection.level {
                Text(Self.usage(level) + ". Changes apply to everyone using this level.")
                    .font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem = failure ?? problem, !name.isEmpty || model.hasChanges {
                Text(problem).foregroundStyle(DesktopTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(alignment: .top) {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("access-level-cancel")
                if let level = selection.level {
                    Button("Review Changes…") { reviewing = true }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(problem != nil || (level.name == name.trimmingCharacters(in: .whitespacesAndNewlines) && !model.hasChanges))
                        .accessibilityIdentifier("access-level-review")
                } else {
                    DesktopActionButton(
                        title: "Create Access Level", workingTitle: "Creating…", doneTitle: "Created",
                        primary: true, showsFailure: false, identifier: "access-level-save"
                    ) {
                        failure = nil
                        saving = true
                        defer { saving = false }
                        do {
                            guard let context else { throw DesktopAPIError.message("Your library isn’t connected.") }
                            try await model.saveLevel(name: name, context: context)
                        } catch {
                            if !(error is CancellationError) { failure = error.localizedDescription }
                            throw error
                        }
                        await reload()
                        dismiss()
                    }
                    .disabled(problem != nil)
                }
            }
        }
        .frame(maxWidth: DesktopDesignTokens.Layout.readingWidth)
        .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
        .padding(.vertical, DesktopDesignTokens.Space.medium)
        .frame(maxWidth: .infinity)
        .background(DesktopTheme.canvas)
        .overlay(alignment: .top) { Divider() }
    }
}
