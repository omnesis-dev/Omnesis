// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopLevelSelection: Identifiable {
    let id = UUID()
    let level: AccessLevelSummary?
    let overview: AccessOverview
}

struct DesktopAccessLevels: View {
    let overview: AccessOverview
    let edit: (AccessLevelSummary?) -> Void

    var body: some View {
        DesktopSection(title: "Access levels") {
            if !overview.levels.isEmpty {
                DesktopRowList(items: overview.levels) { level in
                    DesktopListRow(
                        title: level.name,
                        detail: DesktopLevelEditor.usage(level),
                        art: DesktopIdentityArt(symbol: "person.badge.key"),
                        action: { edit(level) }
                    )
                    .accessibilityIdentifier("access-level-\(level.id)")
                }
            }
            Button("New Access Level…") { edit(nil) }
                .buttonStyle(DesktopButtonStyle())
                .accessibilityIdentifier("access-level-create")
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
    @State private var saving = false
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss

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
            TextField("Access level name", text: $name).textFieldStyle(.roundedBorder)
                .accessibilityIdentifier("access-level-name")
            DesktopAssistantPermissionsEditor(
                model: model, watchesAvailable: store.approvals.features.watches || model.original.answer.map { $0.watches != .off } == true,
                noModel: false, context: context
            )
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { actions }
        .frame(minHeight: 0, maxHeight: .infinity)
        .disabled(saving)
        .onChange(of: context?.id) { dismiss() }
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            if let level = selection.level {
                Text(Self.usage(level) + ". Changes apply to everyone using this level.")
                    .font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem, !name.isEmpty || model.hasChanges {
                Text(problem).foregroundStyle(DesktopTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(alignment: .top) {
                Spacer()
                Button("Cancel") { dismiss() }
                    .buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("access-level-cancel")
                DesktopActionButton(
                    title: "Save Access Level", workingTitle: "Saving…", doneTitle: "Saved",
                    primary: true, identifier: "access-level-save"
                ) {
                    guard let context else { throw DesktopAPIError.message("Your library isn’t connected.") }
                    saving = true
                    defer { saving = false }
                    try await model.saveLevel(name: name, context: context)
                    await reload()
                    dismiss()
                }
                .disabled(problem != nil || (selection.level?.name == name && !model.hasChanges))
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
