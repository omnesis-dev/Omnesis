// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One connected assistant's permissions: what it can do, which sources it reads and under which
/// privacy policy, the access level it shares with other assistants, and disconnecting it.
struct DesktopAssistantAccessView: View {
    let principalId: String
    var context: DesktopAPIContext?
    /// Opens with the disconnect confirmation, as the assistant's Disconnect… menu item does.
    var startDisconnecting = false
    /// Told what to say on the assistants list once the assistant is disconnected.
    var onDisconnected: (String) -> Void = { _ in }
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: DesktopAssistantPermissions
    @State private var models = DesktopAnswerModelProbe()
    @State private var moving = false
    @State private var confirmingDisconnect = false
    @StateObject private var runner = DesktopActionRunner()

    @MainActor init(
        principalId: String,
        context: DesktopAPIContext?,
        startDisconnecting: Bool = false,
        onDisconnected: @escaping (String) -> Void = { _ in }
    ) {
        self.principalId = principalId
        self.context = context
        self.startDisconnecting = startDisconnecting
        self.onDisconnected = onDisconnected
        _model = State(initialValue: DesktopAssistantPermissions(principalId: principalId))
    }

    var body: some View {
        DesktopPage(
            title: model.connection?.principal.name ?? "Assistant",
            subtitle: "What this assistant can use in your library.",
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            if let connection = model.connection, model.overview != nil {
                DesktopAssistantPermissionsEditor(
                    model: model, watchesAvailable: watchesAvailable, noModel: models.hasAnswerModel == false, context: context
                )
                levelScope(connection)
                saveRow
                levelSection(connection)
                disconnectSection
            } else if let failure = model.loadFailure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { reload() }
            } else {
                DesktopLoadingRows(count: 4)
            }
        }
        .task(id: context?.id) {
            guard let context else { return }
            async let probe: Void = models.load(context)
            await model.load(context: context)
            await probe
            if startDisconnecting, model.connection != nil { confirmingDisconnect = true }
        }
        .desktopPage(isPresented: $moving) {
            DesktopAssistantMoveView(model: model, context: context).environment(store)
        }
        .confirmationDialog(
            "Disconnect \(model.connection?.principal.name ?? "this assistant")?",
            isPresented: $confirmingDisconnect
        ) {
            if let level = model.levelLeftUnused {
                Button("Disconnect and Delete “\(level.name)”", role: .destructive) { disconnect(deletingLevel: true) }
                Button("Disconnect, Keep the Access Level") { disconnect(deletingLevel: false) }
            } else {
                Button("Disconnect", role: .destructive) { disconnect(deletingLevel: false) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(model.levelLeftUnused.map {
                "Its sign-in stops working immediately. No other assistant uses the access level “\($0.name)”."
            } ?? "Its sign-in stops working immediately.")
        }
    }

    private var watchesAvailable: Bool {
        store.approvals.features.watches || model.original.answer.map { $0.watches != .off } == true
    }

    @ViewBuilder
    private func levelScope(_ connection: DesktopAssistantPermissions.Connection) -> some View {
        if let level = connection.level, !connection.sharers.isEmpty, model.hasChanges {
            DesktopSection(title: "Who gets this change") {
                Picker("Who gets this change", selection: $model.appliesToLevel) {
                    Text("Everyone on “\(level.name)”: \(([connection.principal.name] + connection.sharers).joined(separator: ", "))")
                        .tag(true)
                    Text("Only \(connection.principal.name), on an access level of its own").tag(false)
                }
                .pickerStyle(.radioGroup).labelsHidden()
                .accessibilityIdentifier("assistant-access-scope")
            }
        }
    }

    private var saveRow: some View {
        HStack(alignment: .top) {
            if let problem = model.problem, model.hasChanges {
                Text(problem).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("assistant-access-problem")
            }
            Spacer()
            if model.hasChanges {
                Button("Revert") { model.revert() }.buttonStyle(DesktopButtonStyle())
            }
            DesktopActionButton(title: "Save", workingTitle: "Saving…", doneTitle: "Saved", primary: true) {
                guard let context else { throw DesktopAPIError.message("Your library isn’t connected. Try again.") }
                try await model.save(context: context)
            }
            .disabled(!model.hasChanges || model.problem != nil)
            .accessibilityIdentifier("assistant-access-save")
        }
    }

    private func levelSection(_ connection: DesktopAssistantPermissions.Connection) -> some View {
        DesktopSection(title: "Access level", footnote: "Assistants on the same access level share its permissions.") {
            DesktopRowGroup {
                DesktopListRow(
                    title: connection.level?.name ?? "No access level yet",
                    detail: connection.sharers.isEmpty ? "Only this assistant uses it"
                        : "Also used by \(connection.sharers.joined(separator: ", "))",
                    art: DesktopIdentityArt(symbol: "person.badge.key")
                ) {
                    // Moving needs somewhere to go: another level, or a level of its own when it shares one.
                    if !model.hasChanges, !model.otherLevels.isEmpty || !connection.sharers.isEmpty || connection.level == nil {
                        Button(model.otherLevels.isEmpty ? "Give It Its Own Level…" : "Move to Another Level…") { moving = true }
                            .buttonStyle(DesktopButtonStyle())
                            .accessibilityIdentifier("assistant-access-move")
                    }
                }
            }
        }
    }

    private var disconnectSection: some View {
        DesktopSection(title: "Disconnect") {
            HStack(alignment: .top) {
                Text("The assistant’s sign-in stops working at once. Connect it again from the assistant to use it later.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                VStack(alignment: .trailing, spacing: DesktopDesignTokens.Space.xSmall) {
                    Button(role: .destructive) { confirmingDisconnect = true } label: {
                        HStack(spacing: DesktopDesignTokens.Space.small) {
                            if runner.isWorking("disconnect") { DesktopActivityIndicator() }
                            Text(runner.isWorking("disconnect") ? "Disconnecting…" : "Disconnect…")
                        }
                    }
                    .buttonStyle(DesktopButtonStyle())
                    .disabled(runner.isWorking("disconnect"))
                    .accessibilityIdentifier("assistant-disconnect")
                    if case .failed(let message) = runner.phase("disconnect") {
                        Text(message).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.danger)
                            .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    private func reload() {
        context?.run { scope in await model.load(context: scope) }
    }

    private func disconnect(deletingLevel: Bool) {
        guard let context else { return }
        runner.run("disconnect") {
            let outcome = try await model.disconnect(deletingLevel: deletingLevel, context: context)
            let name = model.connection?.principal.name ?? "The assistant"
            onDisconnected(outcome ?? "\(name) was disconnected.")
            dismiss()
        }
    }
}

/// Where in the assistant's own app its owner can decide an approval, and what the app shows there. A library that
/// reports no setting shows the default, which is sent only once something is chosen.
struct DesktopAssistantApprovalPicker: View {
    @Binding var choice: AccessAgentAppApprovals?

    private var approvals: AccessAgentAppApprovals {
        choice ?? AccessAgentAppApprovals()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Approve from the agent's app").font(DesktopDesignTokens.Typography.body.weight(.medium))
                    .accessibilityAddTraits(.isHeader)
                Text("You can always approve in the Omnesis app, the portal or your webhook.")
                    .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
            VStack(alignment: .leading, spacing: 0) {
                DesktopPermissionSwitch(
                    title: "Cards in chat apps",
                    detail: "For apps that can show cards, such as ChatGPT and Claude.",
                    isOn: setting(\.cards)
                )
                .accessibilityIdentifier("assistant-access-approval-cards")
                DesktopPermissionSwitch(
                    title: "Questions in the terminal",
                    detail: "For terminal agents that support it, such as Claude Code. The agent waits until you answer there.",
                    isOn: setting(\.terminal)
                )
                .accessibilityIdentifier("assistant-access-approval-terminal")
                if approvals.asksInAgentApp {
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                        Text("What to show").font(DesktopDesignTokens.Typography.body.weight(.medium))
                        Picker("What to show", selection: setting(\.show)) {
                            Text("The answer, with buttons to share it or not").tag(AccessAgentAppApprovals.Show.answer)
                            Text("A link to review and approve the answer in Omnesis").tag(AccessAgentAppApprovals.Show.link)
                        }
                        .pickerStyle(.radioGroup).labelsHidden()
                        .accessibilityIdentifier("assistant-access-approval-show")
                    }
                    .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
                }
            }
            .padding(.leading, DesktopDesignTokens.Space.medium)
        }
    }

    private func setting<Value>(_ field: WritableKeyPath<AccessAgentAppApprovals, Value>) -> Binding<Value> {
        Binding(
            get: { approvals[keyPath: field] },
            set: { value in
                var changed = approvals
                changed[keyPath: field] = value
                choice = changed
            }
        )
    }
}

/// One permission that is on or off: its name, what it allows, and its switch.
struct DesktopPermissionSwitch: View {
    let title: String
    let detail: String
    @Binding var isOn: Bool

    var body: some View {
        Toggle(isOn: $isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
        .toggleStyle(.switch).padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
    }
}

struct DesktopAssistantWatchPicker: View {
    @Binding var choice: AccessWatchApproval

    var body: some View {
        LabeledContent {
            Picker("Watches", selection: $choice) {
                Text("Keeps no watches").tag(AccessWatchApproval.off)
                Text("Keeps watches you approve").tag(AccessWatchApproval.ask)
                Text("Keeps watches your privacy policy allows").tag(AccessWatchApproval.policy)
            }
            .accessibilityIdentifier("assistant-access-watches")
            .labelsHidden()
        } label: {
            Text("Watches").font(DesktopDesignTokens.Typography.body.weight(.medium))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesktopDesignTokens.Space.medium)
    }
}

/// The permission controls of one assistant, bound to its draft.
struct DesktopAssistantPermissionsEditor: View {
    @Bindable var model: DesktopAssistantPermissions
    let watchesAvailable: Bool
    let noModel: Bool
    var context: DesktopAPIContext?

    private var draft: DesktopGrantDraft {
        model.draft
    }

    var body: some View {
        DesktopSection(title: "What it can do") {
            if noModel, draft.answer != nil { DesktopNoAnswerModelNotice() }
            DesktopRowGroup {
                switchRow("Ask questions", detail: "Omnesis answers from your library", isOn: Binding(
                    get: { draft.answer != nil },
                    set: { model.setAnswer($0) }
                ), identifier: "assistant-access-answer")
                if let answer = draft.answer { answerOptions(answer) }
                DesktopRowSeparator()
                switchRow("Read original documents", detail: "The assistant sees the text itself, unchecked", isOn: Binding(
                    get: { draft.direct != nil },
                    set: { model.setDirect($0) }
                ), identifier: "assistant-access-direct")
                DesktopRowSeparator()
                switchRow("Add notes", detail: "The assistant can save notes to your library, without reading anything", isOn: Binding(
                    get: { draft.notes },
                    set: { model.draft.notes = $0 }
                ), identifier: "assistant-access-notes")
            }
        }
        sources
    }

    @ViewBuilder
    private func answerOptions(_ answer: DesktopGrantDraft.Answer) -> some View {
        let policies = model.overview?.policyFamilies ?? []
        DesktopRowSeparator()
        switchRow(
            "Check answers first",
            detail: policies.isEmpty && !answer.reviewed ? "Add a privacy policy to check answers before they leave"
                : answer.reviewed ? "Answers follow your privacy policy before they leave" : "Answers leave without a privacy check",
            isOn: Binding(get: { answer.reviewed }, set: { reviewed in
                model.draft.answer?.reviewed = reviewed
                if reviewed, model.draft.answer?.policyFamilyId.isEmpty == true {
                    model.draft.answer?.policyFamilyId = model.defaultPolicyFamilyId
                }
            }),
            identifier: "assistant-access-reviewed"
        )
        .disabled(policies.isEmpty && !answer.reviewed)
        if answer.reviewed {
            DesktopRowSeparator()
            DesktopPrivacyPolicyPicker(
                policies: policies,
                defaultPolicyFamilyId: model.overview?.defaultPolicyFamilyId,
                selection: Binding(get: { answer.policyFamilyId }, set: { model.draft.answer?.policyFamilyId = $0 })
            )
            .padding(DesktopDesignTokens.Space.medium)
        }
        DesktopRowSeparator()
        DesktopAssistantApprovalPicker(choice: Binding(
            get: { answer.agentAppApprovals },
            set: { model.draft.answer?.agentAppApprovals = $0 }
        ))
        if watchesAvailable {
            DesktopRowSeparator()
            DesktopAssistantWatchPicker(choice: Binding(get: { answer.watches }, set: { model.draft.answer?.watches = $0 }))
        }
    }

    @ViewBuilder
    private var sources: some View {
        let both = draft.answer != nil && draft.direct != nil
        if draft.answer != nil || draft.direct != nil {
            DesktopSection(title: "Which sources") {
                if both {
                    Toggle("Choose sources separately for asking and reading", isOn: $model.separateSources)
                        .toggleStyle(.checkbox)
                        .disabled(model.separateSources && !model.canShareSources)
                        .accessibilityIdentifier("assistant-access-separate-sources")
                }
                if draft.hasFilters, !model.authoringEnabled {
                    Text("This library allows you to review saved filters. Editing is unavailable.")
                        .font(DesktopDesignTokens.Typography.secondary)
                        .foregroundStyle(DesktopTheme.secondary)
                        .accessibilityIdentifier("assistant-access-filters-note")
                }
                if !both || !model.separateSources {
                    picker(answer: draft.answer != nil, identifier: "assistant-access-sources")
                } else {
                    Text("For asking questions").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    picker(answer: true, identifier: "assistant-access-answer-sources")
                    Text("For reading documents").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    picker(answer: false, identifier: "assistant-access-direct-sources")
                }
            }
        }
    }

    private func picker(answer forAnswer: Bool, identifier: String) -> some View {
        let boundary = (forAnswer ? draft.answer?.sources : draft.direct) ?? .none
        let known = model.knownSourceIds
        let update = { (change: (AccessSourceBoundary) -> AccessSourceBoundary) in
            model.updateSources(answer: forAnswer, change)
        }
        return DesktopAccessSourcePicker(
            sources: model.sources,
            isAllowed: { boundary.allows($0) },
            setAllowed: { id, allowed in update { $0.allowing(id, allowed) } },
            allowsFuture: boundary.allowsFutureSources,
            setFuture: { allowed in update { $0.allowingFutureSources(allowed, known: known) } },
            allowAll: { update { $0.allowingAll(known: known) } },
            blockAll: { update { _ in .blockingAll } },
            identifier: identifier,
            filters: .init(
                context: context, levelId: model.levelId, capability: forAnswer ? "answer" : "direct",
                enabled: model.authoringEnabled, policy: { model.policy(sourceId: $0, answer: forAnswer) },
                change: { model.setPolicy($1, sourceId: $0, answer: forAnswer) }
            ),
            canToggle: { model.canSetSource($0, allowed: $1, answer: forAnswer) }
        )
    }

    private func switchRow(_ title: String, detail: String, isOn: Binding<Bool>, identifier: String) -> some View {
        DesktopPermissionSwitch(title: title, detail: detail, isOn: isOn).accessibilityIdentifier(identifier)
    }
}

/// Moves an assistant to another access level, or to a new one keeping its current permissions.
struct DesktopAssistantMoveView: View {
    @Bindable var model: DesktopAssistantPermissions
    var context: DesktopAPIContext?
    @Environment(\.dismiss) private var dismiss
    @State private var selection: String?
    @State private var newName = ""
    private static let newLevel = "new"

    private var chosen: AccessLevelSummary? {
        model.otherLevels.first { $0.id == selection }
    }

    var body: some View {
        DesktopPage(
            title: "Move to another access level",
            subtitle: model.connection?.principal.name,
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            Text("Assistants on the same access level share its permissions.")
                .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
            Picker("Access level", selection: $selection) {
                ForEach(model.otherLevels) { level in
                    Text("\(level.name) (\(level.connectionCount == 1 ? "1 assistant" : "\(level.connectionCount) assistants"))")
                        .tag(Optional(level.id))
                }
                Text("A new access level").tag(Optional(Self.newLevel))
            }
            .pickerStyle(.radioGroup).labelsHidden()
            .accessibilityIdentifier("assistant-move-choice")
            if selection == Self.newLevel {
                TextField("Access level name", text: $newName).textFieldStyle(.roundedBorder).frame(maxWidth: 320)
                    .accessibilityIdentifier("assistant-move-name")
            }
            if let note {
                Text(note).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(alignment: .top) {
                Spacer()
                Button("Cancel") { dismiss() }.buttonStyle(DesktopButtonStyle())
                DesktopActionButton(title: "Move", workingTitle: "Moving…", doneTitle: "Moved", primary: true) {
                    guard let context else { throw DesktopAPIError.message("Your library isn’t connected. Try again.") }
                    let target: DesktopAssistantPermissions.MoveTarget = if let chosen { .existing(chosen) } else { .new(name: newName) }
                    try await model.move(to: target, context: context)
                    dismiss()
                }
                .disabled(selection == nil || (selection == Self.newLevel && newName.trimmingCharacters(in: .whitespaces).isEmpty))
                .accessibilityIdentifier("assistant-move-confirm")
            }
        }
        .onAppear {
            if selection == nil, model.otherLevels.isEmpty { selection = Self.newLevel }
            if newName.isEmpty {
                newName = DesktopAssistantPermissions.firstFreeLevelName(
                    model.connection?.principal.name ?? "Assistant",
                    levels: model.overview?.levels ?? []
                )
            }
        }
    }

    private var note: String? {
        let name = model.connection?.principal.name ?? "This assistant"
        if let chosen { return "\(name) will get the permissions of \(chosen.name)." }
        if selection == Self.newLevel { return "\(name) will keep its current permissions on the new access level." }
        return nil
    }
}
