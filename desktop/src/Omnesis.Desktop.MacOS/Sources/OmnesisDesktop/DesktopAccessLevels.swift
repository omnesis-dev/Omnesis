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
    /// Names the link to the policy that answers are checked against, where the terms offer it.
    let policyLink: String?

    init(level: AccessLevelSummary, overview: AccessOverview) {
        self.init(draft: DesktopGrantDraft(rules: level.rules, fallbackPolicyFamilyId: overview.defaultPolicyFamilyId ?? ""), overview: overview)
    }

    init(draft: DesktopGrantDraft, overview: AccessOverview, policyLink: String? = nil) {
        self.draft = draft
        self.overview = overview
        self.policyLink = policyLink
    }

    var body: some View {
        terms
        if let policyLink, let policy = draft.reviewingPolicy(in: overview) {
            DesktopRowSeparator()
            DesktopPolicyLink(title: "Read “\(policy.name)”", familyId: policy.id, name: policy.name, identifier: policyLink)
        }
    }

    private var terms: some View {
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
            term("Answers", draft.answer.map { answer in
                let policy = overview.policyFamilies.first { $0.id == answer.policyFamilyId }?.name ?? "Privacy policy"
                return [
                    answer.reviewed ? "Reviewed by \(policy)" : "Without review",
                    sources(answer.sources, filters: answer.filters), answer.watches.term,
                ].compactMap { $0 }.joined(separator: " · ")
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
        return [
            scope, filters.policies.isEmpty ? nil : "Filtered",
            // "All sources" already holds for the ones to come.
            boundary.readsEverySource ? nil : boundary.allowsFutureSources ? "New sources: Automatic" : "New sources: Blocked",
        ].compactMap { $0 }.joined(separator: " · ")
    }
}

extension AccessWatchApproval {
    /// Whether an assistant may be told later about something new, or nil when it may not.
    var term: String? {
        switch self {
        case .off: nil
        case .policy: "Keeps watches your privacy policy allows"
        case .ask: "Keeps watches you approve"
        }
    }
}

extension DesktopGrantDraft {
    func reviewingPolicy(in overview: AccessOverview) -> AccessPolicyFamilySummary? {
        guard let answer, answer.reviewed else { return nil }
        return overview.policyFamilies.first { $0.id == answer.policyFamilyId }
    }
}

/// Opens a privacy policy from where it is applied.
struct DesktopPolicyLink: View {
    let title: String
    let familyId: String
    let name: String
    let identifier: String
    @Environment(DesktopStore.self) private var store
    @State private var reading = false

    var body: some View {
        Button(title) { reading = true }
            .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
            .accessibilityIdentifier(identifier)
            .padding(DesktopDesignTokens.Space.medium)
            .frame(maxWidth: .infinity, alignment: .leading)
            .desktopPage(isPresented: $reading) { DesktopPrivacyPolicyView(familyId: familyId, name: name).environment(store) }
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
    @State private var openedPolicy: AccessPolicyFamilySummary?
    @Environment(DesktopStore.self) private var store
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
        .desktopPage(item: $openedPolicy) { DesktopPrivacyPolicyView(familyId: $0.id, name: $0.name).environment(store) }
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
                    if let policy = DesktopGrantDraft(rules: level.rules, fallbackPolicyFamilyId: "").reviewingPolicy(in: overview) {
                        Button("Read “\(policy.name)”") { openedPolicy = policy }
                    }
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
                throw DesktopAssistantPermissions.refusal(
                    error, fallback: "Couldn’t update this level. Try again.",
                    inUse: "Something uses this access level now, so it was not deleted."
                )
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
            throw Self.refusal(
                error, fallback: "Couldn’t save this access level. Try again.",
                stale: "This access level changed elsewhere, so nothing was saved. Your changes are kept."
            )
        }
    }
}

struct DesktopLevelEditor: View {
    /// How often the level is read again while its page is open.
    @MainActor static var rereads = Duration.seconds(30)

    let selection: DesktopLevelSelection
    let context: DesktopAPIContext?
    let reload: () async -> Void
    @State private var model: DesktopAssistantPermissions
    @State private var name: String
    /// The level as it was when the owner began, which is what a save is bound to; nil for a new one.
    @State private var level: AccessLevelSummary?
    /// The access levels and connections as they are now, once read.
    @State private var latest: AccessOverview?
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
        _level = State(initialValue: selection.level)
        _model = State(initialValue: DesktopAssistantPermissions(level: selection.level, overview: selection.overview))
    }

    static func usage(_ level: AccessLevelSummary) -> String {
        let count = level.connectionCount + (level.devices?.count ?? 0)
        return count == 0 ? "Not in use" : count == 1 ? "Used by one connection" : "Used by \(count) connections"
    }

    private var problem: String? {
        accessLevelNameProblem(name, id: model.levelId, levels: (latest ?? selection.overview).levels) ?? model.problem
    }

    private var current: AccessLevelSummary? {
        latest?.levels.first { $0.id == level?.id }
    }

    /// The level was changed or deleted elsewhere since the owner began.
    private var moved: Bool {
        latest != nil && level != nil && current?.revision != level?.revision
    }

    private var changed: Bool {
        model.hasChanges || name.trimmingCharacters(in: .whitespacesAndNewlines) != (level?.name ?? "")
    }

    var body: some View {
        DesktopPage(
            title: level?.name ?? "New access level",
            subtitle: "Choose what assistants and integrations can use.",
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            if moved { movedCard }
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
        .task(id: context?.id) {
            guard let context else { return }
            while !Task.isCancelled, context.isCurrent {
                latest = await DesktopLevelReviewView.read(context) ?? latest
                do { try await Task.sleep(for: Self.rereads) } catch { return }
            }
        }
        // What was only looked at follows the level. What was changed is never replaced by itself.
        .onChange(of: current?.revision) { if moved, !changed, !reviewing, current != nil { loadLatest() } }
        .onChange(of: context?.id) { dismiss() }
        .desktopPage(isPresented: $reviewing, key: reviewPage) {
            if let level {
                DesktopLevelReviewView(
                    model: model, level: level, name: name.trimmingCharacters(in: .whitespacesAndNewlines), context: context,
                    latest: $latest
                ) {
                    await reload()
                    guard navigator?.closeWithOpener(id: reviewPage) != true else { return }
                    reviewing = false
                    dismiss()
                }.environment(store)
            }
        }
    }

    private var movedCard: some View {
        DesktopStatusCard(
            kind: .attention,
            title: current == nil ? "This access level was deleted on another device." : "This access level changed elsewhere",
            message: current == nil ? nil
                : "Your changes are kept here, but can’t be saved over it. Loading the latest version discards them."
        ) {
            Button(current == nil ? "Close" : "Load the Latest Version") {
                if current == nil { dismiss() } else { loadLatest() }
            }
            .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("access-level-latest")
        }
        .accessibilityIdentifier("access-level-moved")
    }

    private func loadLatest() {
        guard let latest, let current else { return }
        level = current
        name = current.name
        model = DesktopAssistantPermissions(level: current, overview: latest)
        failure = nil
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if let level {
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
                if level != nil {
                    Button("Review Changes…") { reviewing = true }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(problem != nil || moved || !changed)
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
