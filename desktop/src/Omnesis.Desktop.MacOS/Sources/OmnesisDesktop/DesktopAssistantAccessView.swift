// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Connection actions can move or disconnect one sign-in. Shared permission edits live on the level.
struct DesktopAssistantAccessView: View {
    var context: DesktopAPIContext?
    /// Opens with the disconnect confirmation, as the assistant's Disconnect… menu item does.
    var startDisconnecting = false
    /// Told what to say on the assistants list once the assistant is disconnected.
    var onDisconnected: (String) -> Void = { _ in }
    @Environment(\.dismiss) private var dismiss
    @State private var model: DesktopAssistantPermissions
    @Environment(DesktopStore.self) private var store
    @State private var editingLevel: DesktopLevelSelection?
    @State private var moving = false
    @State private var confirmingDisconnect = false
    @State private var didOfferDisconnect = false
    @State private var renaming = false
    @State private var newName = ""
    @StateObject private var runner = DesktopActionRunner()

    @MainActor init(
        principalId: String, grantId: String,
        context: DesktopAPIContext?,
        startDisconnecting: Bool = false,
        onDisconnected: @escaping (String) -> Void = { _ in }
    ) {
        self.context = context
        self.startDisconnecting = startDisconnecting
        self.onDisconnected = onDisconnected
        _model = State(initialValue: DesktopAssistantPermissions(principalId: principalId, grantId: grantId))
    }

    private var subtitle: String {
        guard let connection = model.connection, let overview = model.overview,
              let entry = DesktopAssistantEntry.entries(overview).first(where: { $0.grantId == connection.grant.id })
        else { return "Connection details" }
        let app = entry.clientName.flatMap { $0 == entry.name ? nil : "Signed in from \($0)" }
        return [app, entry.use].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        DesktopPage(
            title: model.connection?.principal.name ?? "Assistant",
            subtitle: subtitle,
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            if let connection = model.connection {
                Button("Rename…") {
                    newName = connection.principal.name
                    renaming = true
                }
                .buttonStyle(DesktopButtonStyle()).disabled(runner.isWorking("rename"))
                .accessibilityIdentifier("assistant-rename")
            }
        } content: {
            if case .failed(let message) = runner.phase("rename") { DesktopInlineFailure(message: message) }
            if let failure = model.loadFailure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { reload() }
            } else if let connection = model.connection, let overview = model.overview {
                DesktopConnectionDetails(
                    connection: connection, overview: overview, draft: model.original,
                    move: { moving = true },
                    edit: { editingLevel = DesktopLevelSelection(level: $0, overview: overview) }
                )
                DesktopSignInsSection(signIns: connection.grant.credentials.filter { $0.revokedAt == nil })
                disconnectSection
            } else {
                DesktopLoadingRows(count: 2)
            }
        }
        .alert("Rename “\(model.connection?.principal.name ?? "")”", isPresented: $renaming) {
            TextField("Name", text: $newName)
            Button("Rename") { rename() }.disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        }
        .desktopPage(isPresented: $moving) {
            DesktopAssistantMoveView(model: model, context: context)
        }
        .desktopPage(item: $editingLevel) { selection in
            DesktopLevelEditor(selection: selection, context: context) {
                if let context { await model.load(context: context) }
            }.environment(store)
        }
        .task(id: context?.id) {
            guard let context else { return }
            await model.load(context: context)
            if startDisconnecting, !didOfferDisconnect, model.connection != nil {
                didOfferDisconnect = true
                confirmingDisconnect = true
            }
        }
        .confirmationDialog(
            "Disconnect \(model.connection?.principal.name ?? "this assistant")?",
            isPresented: $confirmingDisconnect
        ) {
            if let level = model.levelLeftUnused {
                Button("Disconnect, Keep the Access Level") { disconnect(deletingLevel: false) }
                Button("Disconnect and Delete “\(level.name)”", role: .destructive) { disconnect(deletingLevel: true) }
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

    private func rename() {
        guard let context, let principalId = model.principalId else { return }
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        runner.run("rename") {
            try await DesktopAssistantPermissions.rename(principalId, to: name, context: context)
            await model.load(context: context)
        }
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

/// Every sign-in of one connection: which app, since when, and when it last used the library.
struct DesktopSignInsSection: View {
    let signIns: [AccessCredentialSummary]

    var body: some View {
        if !signIns.isEmpty {
            DesktopSection(title: "Sign-ins") {
                DesktopRowList(items: signIns) { signIn in
                    DesktopListRow(
                        title: signIn.clientName.flatMap { $0.isEmpty ? nil : $0 } ?? "An assistant", detail: Self.detail(signIn),
                        art: DesktopAssistantBrand.art(for: signIn.clientName), status: Self.status(signIn)
                    )
                    .accessibilityIdentifier("assistant-sign-in-\(signIn.id)")
                }
            }
        }
    }

    static func detail(_ signIn: AccessCredentialSummary) -> String {
        let since = signIn.createdAt.flatMap { DesktopFriendlyDate.short(DesktopFriendlyDate.date(milliseconds: $0)) }
        let used = signIn.lastUsedAt.flatMap { DesktopFriendlyDate.relative(Date(timeIntervalSince1970: Double($0) / 1000)) }
        return [since.map { "Signed in \($0)" }, used.map { "last used \($0)" } ?? "not used yet"].compactMap { $0 }.joined(separator: " · ")
    }

    static func status(_ signIn: AccessCredentialSummary) -> (DesktopStatusKind, String)? {
        switch signIn.status {
        case "active": nil
        case "pending": (.attention, "Finishing sign-in")
        default: (.attention, "Signed out")
        }
    }
}

/// Permissions belong to the level. A move changes just the selected connection.
struct DesktopConnectionDetails: View {
    let connection: DesktopAssistantPermissions.Connection
    let overview: AccessOverview
    let draft: DesktopGrantDraft
    let move: () -> Void
    let edit: (AccessLevelSummary) -> Void

    var body: some View {
        let grant = connection.grant
        let ended = grant.expiresAt.map { $0 <= Int64(Date().timeIntervalSince1970 * 1000) } ?? false
        DesktopSection(title: "Access level") {
            DesktopRowGroup {
                DesktopListRow(
                    title: connection.level?.name ?? "No listed level",
                    detail: ended ? "Access ended" : "Moving changes only this connection.",
                    art: DesktopAssistantBrand.art(for: grant.credentials.compactMap(\.clientName).first)
                ) {
                    Button("Move Access Level…", action: move)
                        .buttonStyle(DesktopButtonStyle())
                        .disabled(ended)
                        .accessibilityIdentifier("assistant-access-move")
                }
                DesktopRowSeparator()
                DesktopLevelTerms(draft: draft, overview: overview, policyLink: "assistant-policy-open")
            }
            if let level = connection.level {
                HStack {
                    Text(connection.sharers.isEmpty ? "Edits apply to the entire level." :
                        "Editing this level also changes access for \(connection.sharers.joined(separator: ", ")).")
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button("Edit Level…") { edit(level) }
                        .buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("assistant-edit-level")
                }
            }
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
                        DesktopRadioGroup(title: "What to show", selection: setting(\.show), choices: [
                            DesktopRadioChoice(value: .answer, title: "The answer, with buttons to share it or not"),
                            DesktopRadioChoice(value: .link, title: "A link to review and approve the answer in Omnesis"),
                        ])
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
                        .toggleStyle(.desktopCheckbox)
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
    private enum Selection: Hashable {
        case existing(String)
        case newLevel
    }

    @State private var selection: Selection?
    @State private var newName = ""

    private var levelChoices: [DesktopRadioChoice<Selection?>] {
        model.otherLevels.map { level in
            let assistants = level.connectionCount == 1 ? "1 assistant" : "\(level.connectionCount) assistants"
            return DesktopRadioChoice(value: .existing(level.id), title: "\(level.name) (\(assistants))")
        } + [DesktopRadioChoice(value: .newLevel, title: "A new access level")]
    }

    private var chosen: AccessLevelSummary? {
        guard case .existing(let id) = selection else { return nil }
        return model.otherLevels.first { $0.id == id }
    }

    var body: some View {
        DesktopPage(
            title: "Move to another access level",
            subtitle: "Only \(model.connection?.principal.name ?? "this connection") will move. Other connections keep their permissions.",
            width: DesktopDesignTokens.Layout.readingWidth
        ) {
            Text("Current level · \(model.connection?.level?.name ?? "Unassigned")")
                .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
            DesktopRadioGroup(title: "Access level", selection: $selection, choices: levelChoices)
            .accessibilityIdentifier("assistant-move-choice")
            if selection == .newLevel {
                TextField("Access level name", text: $newName).desktopField().frame(maxWidth: 320)
                    .accessibilityIdentifier("assistant-move-name")
            }
            if let chosen, let overview = model.overview {
                DesktopRowGroup { DesktopLevelTerms(level: chosen, overview: overview) }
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
                    if let chosen {
                        try await model.move(to: .existing(chosen), context: context)
                    } else if selection == .newLevel {
                        try await model.move(to: .new(name: newName), context: context)
                    } else {
                        throw DesktopAPIError.message("Choose an access level.")
                    }
                    dismiss()
                }
                .disabled(selection == .newLevel ? newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : chosen == nil)
                .accessibilityIdentifier("assistant-move-confirm")
            }
        }
        .onAppear {
            if selection == nil, model.otherLevels.isEmpty { selection = .newLevel }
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
        if selection == .newLevel { return "\(name) will keep its current permissions on the new access level." }
        return nil
    }
}
