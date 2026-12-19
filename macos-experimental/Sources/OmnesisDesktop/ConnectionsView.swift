// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

/// A compact alternative to an icon tile for secondary choices on connection pages.
/// A row uses a tap gesture. Keep the same keyboard activation as the primary tiles.
struct DesktopConnectionChoice: View {
    let title: String
    let detail: String
    let art: DesktopIdentityArt
    let action: () -> Void

    var body: some View {
        DesktopListRow(title: title, detail: detail, art: art, action: action)
            .focusable()
            .onKeyPress(keys: [.space, .return], phases: .down) { press in
                guard press.modifiers.isEmpty else { return .ignored }
                action()
                return .handled
            }
    }
}

/// One assistant connection as the page lists it.
struct DesktopAssistantEntry: Identifiable {
    let id: String
    let name: String
    let clientName: String?
    let level: String?
    let lastUsed: Date?
    let state: State

    enum State { case connected, finishing, signedOut, ended }

    var status: (DesktopStatusKind, String) {
        switch state {
        case .connected: (.ready, "Connected")
        case .finishing: (.working, "Finishing sign-in")
        case .signedOut: (.attention, "Signed out")
        case .ended: (.off, "Access ended")
        }
    }

    var detail: String {
        let use = switch state {
        case .connected: lastUsed.flatMap { DesktopFriendlyDate.relative($0) }.map { "Last used \($0)" } ?? "Not used yet"
        case .finishing: "Finish signing in from the assistant"
        case .signedOut: "Connect it again from the assistant to keep using it"
        case .ended: "It can no longer use your library"
        }
        return [use, level].compactMap { $0 }.joined(separator: " · ")
    }

    static func entries(_ overview: AccessOverview, now: Date = Date()) -> [DesktopAssistantEntry] {
        let nowMs = Int64(now.timeIntervalSince1970 * 1000)
        return overview.principals.filter { $0.revokedAt == nil }.flatMap { principal in
            principal.grants.filter { $0.revokedAt == nil }.map { grant in
                let signIns = grant.credentials.filter { $0.revokedAt == nil }
                let state: State = if let expires = grant.expiresAt, expires <= nowMs { .ended }
                else if grant.credentials.isEmpty || signIns.contains(where: { $0.status == "active" }) { .connected }
                else if signIns.contains(where: { $0.status == "pending" }) { .finishing }
                else { .signedOut }
                let used = signIns.compactMap(\.lastUsedAt).max()
                return DesktopAssistantEntry(
                    id: principal.id + "/" + grant.id,
                    name: principal.name,
                    clientName: signIns.compactMap(\.clientName).first ?? grant.credentials.compactMap(\.clientName).first,
                    level: grant.levelId.flatMap { id in overview.levels.first { $0.id == id }?.name },
                    lastUsed: used.map { Date(timeIntervalSince1970: Double($0) / 1000) },
                    state: state
                )
            }
        }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    var principalId: String {
        String(id.prefix { $0 != "/" })
    }
}

// MARK: - Assistants page

/// The assistant whose permissions page is open, and whether it opened to disconnect it.
struct DesktopAssistantEditing: Identifiable, Equatable {
    let principalId: String
    let disconnecting: Bool
    var id: String {
        principalId + (disconnecting ? "/disconnect" : "")
    }
}

/// Assistants: what is waiting for you, the assistants already connected, and how to connect another.
struct DesktopAssistantsView: View {
    var context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var connections: DesktopConnections
    @State private var chatColumns = 2
    @State private var connecting: DesktopAssistantKind?
    @State private var openedAnswer: PrivacyApprovalSummary?
    @State private var openedConnection: AccessPendingRequest?
    @State private var openedWatch: DesktopWatchDecision?
    @State private var showingPolicies = false
    @State private var editingLevel: DesktopLevelSelection?
    @State private var renaming: DesktopAssistantEntry?
    @State private var newName = ""
    @State private var editing: DesktopAssistantEditing?
    @State private var notice: String?
    @StateObject private var runner = DesktopActionRunner()
    private var marks: DesktopAssistantMarks {
        .shared
    }

    @MainActor init(context: DesktopAPIContext?, connections: DesktopConnections? = nil) {
        self.context = context
        _connections = State(initialValue: connections ?? DesktopConnections())
    }

    private var entries: [DesktopAssistantEntry] {
        connections.overview.map { DesktopAssistantEntry.entries($0) } ?? []
    }

    var body: some View {
        DesktopPage(title: "Assistants", subtitle: "AI assistants that can ask your library questions.") {
            DesktopApprovalsSection(openedAnswer: $openedAnswer, openedConnection: $openedConnection, openedWatch: $openedWatch)
            if let notice { DesktopStatusCard(kind: .ready, title: notice).accessibilityIdentifier("assistant-notice") }
            connected
            if let overview = connections.overview {
                DesktopAccessLevels(overview: overview) { editingLevel = DesktopLevelSelection(level: $0, overview: overview) }
            }
            DesktopSection(title: entries.isEmpty ? "Connect an assistant" : "Connect another assistant") {
                DesktopTileGrid(uniformText: true, columnCount: chatColumns) {
                    ForEach(DesktopAssistantKind.allCases.filter(\.isChatApp)) { kind in
                        DesktopIconTile(title: kind.title, detail: kind.detail, art: marks.art(kind.mark)) { connecting = kind }
                            .accessibilityIdentifier("connect-assistant-\(kind.rawValue)")
                    }
                }
                .onGeometryChange(for: Int.self) { DesktopTileLayout.columns(for: $0.size.width) } action: { chatColumns = $0 }
            }
            DesktopSection(title: "Developer tools and other assistants") {
                DesktopRowList(items: DesktopAssistantKind.allCases.filter { !$0.isChatApp }) { kind in
                    DesktopConnectionChoice(title: kind.title, detail: kind.detail, art: marks.art(kind.mark), action: { connecting = kind })
                        .accessibilityIdentifier("connect-assistant-\(kind.rawValue)")
                }
            }
            DesktopSection(title: "Privacy") {
                DesktopRowGroup {
                    DesktopListRow(
                        title: "Privacy policies",
                        detail: "What assistants may learn from reviewed answers",
                        art: DesktopIdentityArt(symbol: "hand.raised.fill"),
                        action: { showingPolicies = true }
                    ).accessibilityIdentifier("assistant-policies")
                    DesktopRowSeparator()
                    DesktopListRow(
                        title: "Audit",
                        detail: "What assistants asked and what they received",
                        art: DesktopIdentityArt(symbol: "list.bullet.rectangle"),
                        action: { store.destination = .audit }
                    )
                }
            }
        }
        .desktopPage(item: $connecting) { kind in DesktopConnectAssistantView(kind: kind, context: context).environment(store) }
        .desktopPage(item: $openedAnswer) { approval in DesktopHeldAnswerView(approval: approval).environment(store) }
        .desktopPage(item: $openedConnection) { request in
            DesktopConnectAssistantView(kind: .other, context: context, waiting: request).environment(store)
        }
        .desktopPage(item: $openedWatch) { decision in
            switch decision {
            case .request(let request): DesktopWatchRequestView(request: request).environment(store)
            case .change(let change): DesktopWatchChangeView(change: change).environment(store)
            }
        }
        .desktopPage(item: $editingLevel) { selection in
            DesktopLevelEditor(selection: selection, context: context) {
                if let context { await connections.load(context: context) }
            }.environment(store)
        }
        .desktopPage(isPresented: $showingPolicies) { DesktopPrivacyPoliciesView().environment(store) }
        .desktopPage(item: $editing) { target in
            DesktopAssistantAccessView(
                principalId: target.principalId,
                context: context,
                startDisconnecting: target.disconnecting,
                onDisconnected: { notice = $0 }
            ).environment(store)
        }
        .desktopOpensApprovals([.answer, .connection, .watchRequest, .watchChange]) { open($0) }
        .alert("Rename \(renaming?.name ?? "")", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Rename") { if let entry = renaming { rename(entry) } }
                .disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        }
        .task(id: context?.id) {
            if let context { await marks.load(context) }
        }
        .task(id: context?.id) {
            guard let context else { return }
            while !Task.isCancelled, context.isCurrent {
                await connections.load(context: context)
                let waiting = entries.contains { $0.state == .finishing }
                do { try await Task.sleep(for: .seconds(waiting ? 5 : 30)) } catch { break }
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { reload() } }
        .onChange(of: connecting) { if connecting == nil { reload() } }
        .onChange(of: openedConnection) { if openedConnection == nil { reload() } }
        .onChange(of: editing) { if editing == nil { reload() } }
    }

    @ViewBuilder
    private var connected: some View {
        if connections.overview == nil, let failure = connections.failure {
            DesktopInlineFailure(message: failure)
        } else if connections.overview == nil {
            DesktopLoadingRows(count: 2)
        } else if !entries.isEmpty {
            DesktopSection(title: "Your assistants") {
                DesktopRowList(items: entries) { entry in
                    DesktopListRow(
                        title: entry.name,
                        detail: rowDetail(entry),
                        art: DesktopAssistantBrand.art(for: entry.clientName),
                        status: runner.isWorking(entry.id) ? (.working, "Renaming…") : entry.status,
                        action: { open(entry, disconnecting: false) }
                    ) {
                        DesktopRowMenu(label: "Actions for \(entry.name)") {
                            Button("Change Access…") { open(entry, disconnecting: false) }
                            Button("Rename…") {
                                newName = entry.name
                                renaming = entry
                            }
                            Divider()
                            Button("Disconnect…", role: .destructive) { open(entry, disconnecting: true) }
                        }
                    }
                }
            }
        }
    }

    private func reload() {
        context?.run { scope in await connections.load(context: scope) }
    }

    private func open(_ entry: DesktopAssistantEntry, disconnecting: Bool) {
        notice = nil
        editing = DesktopAssistantEditing(principalId: entry.principalId, disconnecting: disconnecting)
    }

    /// The row's detail, or why its last rename failed.
    private func rowDetail(_ entry: DesktopAssistantEntry) -> String {
        if case .failed(let message) = runner.phase(entry.id) { return message }
        return entry.detail
    }

    /// Shows a waiting item's own page, as choosing its row does.
    private func open(_ target: DesktopApprovalTarget) {
        let approvals = store.approvals
        // One request page at a time: the one asked for replaces whichever was open.
        if target.kind != .answer { openedAnswer = nil }
        if target.kind != .connection { openedConnection = nil }
        if target.kind != .watchRequest, target.kind != .watchChange { openedWatch = nil }
        switch target.kind {
        case .answer: openedAnswer = approvals.answers.first { $0.id == target.id }
        case .connection: openedConnection = approvals.connections.first { $0.id == target.id }
        case .watchRequest: openedWatch = approvals.watchRequests.first { $0.id == target.id }.map { .request($0) }
        case .watchChange: openedWatch = approvals.watchChanges.first { $0.watchId == target.id }.map { .change($0) }
        case .device, .tailscaleJoin: break
        }
    }

    private func rename(_ entry: DesktopAssistantEntry) {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let context else { return }
        runner.run(entry.id) {
            do {
                try await context.mutate("PATCH", "admin/access/principals/\(pathPart(entry.principalId))", body: ["name": name])
            } catch {
                throw DesktopAPIError.message(DesktopPlainFailure.message(
                    error,
                    fallback: "This assistant could not be renamed. Try again."
                ))
            }
            await connections.load(context: context)
        }
    }
}

// MARK: - Connect one assistant

/// The steps for one assistant: add Omnesis there, confirm the request it shows, then choose what
/// it may use. Opened for a waiting request, it starts at the last step.
struct DesktopConnectAssistantView: View {
    let kind: DesktopAssistantKind
    var context: DesktopAPIContext?
    var waiting: AccessPendingRequest?
    @Environment(DesktopStore.self) private var store
    @State private var connections = DesktopConnections()
    @State private var authorization = DesktopAgentAuthorization()
    @State private var status = DesktopAssistantConnections()
    @State private var retry = 0
    private struct AddressRequest: Equatable {
        let contextID: UInt64?
        let retry: Int
    }

    /// The pairing code an agent that installs the Omnesis plugin joins with, made when the page opens.
    @State private var pairing = DesktopCodePairing()

    private var title: String {
        if let waiting { return "\(waiting.clientName) wants to connect" }
        return kind == .other ? "Connect an assistant" : "Connect \(kind.title)"
    }

    var body: some View {
        DesktopPage(title: title, width: DesktopDesignTokens.Layout.readingWidth) {
            if let decision = authorization.decision {
                DesktopAssistantDecisionView(decision: decision, kind: kind)
                if decision == .approved { DesktopAssistantStatusView(model: status) }
            } else if let request = authorization.request, let requestID = authorization.requestID, let overview = connections.overview {
                DesktopAssistantConsentForm(
                    envelope: request,
                    requestID: requestID,
                    overview: overview,
                    authorization: authorization,
                    context: context
                )
            } else if connections.waitingForAddress {
                DesktopStatusCard(
                    kind: .working,
                    title: connections.readiness == .settingUp ? "Setting up your secure address…" : "Reconnecting to Omnesis…",
                    message: "Setup continues here automatically."
                )
            } else if let mcp = connections.mcpURL {
                if waiting == nil {
                    addStep(mcp)
                    if !kind.pairs { confirmStep(mcp) }
                } else if authorization.busy || authorization.failure == nil {
                    DesktopLoadingRows(count: 3)
                }
            } else if connections.failure == nil {
                DesktopLoadingRows(count: 3)
            }
            if let failure = authorization.failure {
                DesktopInlineFailure(message: failure)
            } else if let failure = connections.failure, !connections.waitingForAddress {
                DesktopInlineFailure(message: failure, retryTitle: "Try again", retry: { retry += 1 })
            }
        }
        .task(id: AddressRequest(contextID: context?.id, retry: retry)) {
            await pairing.follow(context)
            guard let context else { return }
            await connections.loadReadyAddress(context: context)
            guard context.isCurrent, !Task.isCancelled, let mcp = connections.mcpURL else { return }
            if let waiting, let overview = connections.overview {
                authorization.requestLookup(id: waiting.id, context: context, overview: overview, expectedResource: mcp)
            } else if kind.pairs, waiting == nil, pairing.code == nil {
                await pairing.create(kind: "agent", repairDeviceId: nil, context: context)
            }
        }
        .task(id: authorization.decision == .approved) {
            if authorization.decision == .approved { await status.observe(context) }
        }
        .onDisappear { Task { await pairing.close() } }
    }

    private func addStep(_ mcp: URL) -> some View {
        DesktopSection(title: (kind.pairs ? "" : "1. ") + "Add Omnesis to \(kind == .other ? "your assistant" : kind.title)") {
            if kind == .chatgpt {
                DesktopChatGPTInstructions(mcpURL: mcp)
            } else if kind.pairs, pairing.code == nil {
                if let failure = pairing.failure {
                    DesktopInlineFailure(message: failure, retryTitle: "Try again", retry: { retry += 1 })
                } else { DesktopLoadingRows(count: 2) }
            } else {
                DesktopAssistantSteps(
                    steps: steps,
                    address: mcp,
                    commands: kind.commands(mcp: mcp, gateway: connections.gatewayOrigin, code: pairing.code?.pairingCode)
                )
            }
        }
    }

    private var steps: [String] {
        switch kind {
        case .claudeCode: [
                "Run one of these commands in your terminal. The plugin adds the same server plus skills that teach Claude to use Omnesis.",
                "In Claude Code, type /mcp, choose omnesis, then Authenticate.",
            ]
        case .codex: [
                "Codex 0.147 or later is needed. Run codex update if yours is older.",
                "Run these commands in your terminal. Codex opens the sign-in as soon as the server is added.",
                "Start a new thread in Codex afterwards.",
            ]
        case .claude: [
                "On claude.ai or in the Claude desktop app, open Customize, then Connectors.",
                "Add a custom connector named Omnesis with your library’s address.",
                "Choose Connect and finish the sign-in that opens.",
            ]
        case .grok, .muse: [
                "Copy this message and send it to \(kind.title).",
                "Finish the sign-in it opens.",
            ]
        case .antigravity: [
                "Run this command in your terminal.",
                "In Antigravity, type /mcp, choose omnesis, then Authenticate, and approve in the browser that opens.",
                "Copy the authorization code the Antigravity page shows and paste it into Antigravity.",
            ]
        case .openclaw, .hermes: [
                "On the computer that runs \(kind.title), run one of these commands.",
                "It installs the Omnesis plugin and restarts \(kind.title) once you agree. The code in the command works once.",
            ]
        case .chatgpt, .other: [
                "In your assistant’s settings, add a remote MCP server named Omnesis.",
                "Paste your library’s address and choose OAuth sign-in.",
            ]
        }
    }

    private func confirmStep(_ mcp: URL) -> some View {
        DesktopSection(title: "2. Confirm it’s you") {
            Text("When the sign-in shows a short code, enter it here. Only enter a code for a connection you started.")
                .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: DesktopDesignTokens.Space.small) {
                Text("Confirmation code").font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    .accessibilityIdentifier("assistant-comparison-code-label")
                TextField("ABCD-1234", text: $authorization.code).textFieldStyle(.roundedBorder).frame(maxWidth: 200)
                    .font(.system(.body, design: .monospaced))
                    .accessibilityIdentifier("assistant-comparison-code")
                    .onSubmit { find(mcp) }
                Button("Continue") { find(mcp) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(authorization.code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || authorization.busy)
                    .accessibilityIdentifier("assistant-find-request")
            }
        }
    }

    private func find(_ mcp: URL) {
        if let context, let overview = connections.overview {
            authorization.requestLookup(context: context, overview: overview, expectedResource: mcp)
        }
    }
}

/// Numbered steps with what to copy: the library's address, or the commands or message the
/// assistant needs.
struct DesktopAssistantSteps: View {
    let steps: [String]
    let address: URL
    var commands: [DesktopAssistantCommand] = []

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                DesktopAssistantStep(number: index + 1) { Text(step) }
            }
            if commands.isEmpty {
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Text(address.absoluteString).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        .lineLimit(1).truncationMode(.middle)
                    DesktopCopyButton(title: "Copy address", value: address.absoluteString)
                }
            }
            ForEach(commands) { command in
                VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                    Text(command.label).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                        Text(command.value).font(.system(.callout, design: command.kind == .command ? .monospaced : .default))
                            .textSelection(.enabled).lineLimit(3).truncationMode(.middle)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        DesktopCopyButton(title: command.kind == .command ? "Copy command" : "Copy message", value: command.value)
                            .accessibilityIdentifier("assistant-copy-" + command.id)
                    }
                }
            }
        }
        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

/// What a connecting assistant may use: reviewed answers by default and the sources you tick.
struct DesktopAssistantConsentForm: View {
    let envelope: AccessAuthorizationLookupEnvelope
    let requestID: UUID
    let overview: AccessOverview
    @Bindable var authorization: DesktopAgentAuthorization
    var context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var models = DesktopAnswerModelProbe()

    private func sourcePicker(direct: Bool) -> some View {
        DesktopAccessSourcePicker(
            sources: overview.sources.filter(\.available),
            isAllowed: { authorization[direct: direct].allowed.contains($0) },
            setAllowed: { authorization[direct: direct].setAllowed($0, $1) },
            allowsFuture: authorization[direct: direct].includeFuture,
            setFuture: { authorization[direct: direct].includeFuture = $0 },
            allowAll: { authorization[direct: direct].allowed = overview.availableSourceIds },
            blockAll: { authorization[direct: direct].blockAll() },
            identifier: direct && authorization.separateSources ? "assistant-direct-sources" : "assistant-sources",
            filters: .init(
                context: context, levelId: "new", capability: direct ? "direct" : "answer",
                enabled: overview.sourceFilters?.enabled == true,
                policy: { authorization[direct: direct].filters.policy(sourceId: $0) },
                change: { authorization.setFilter($1, sourceId: $0, direct: direct, requestID: requestID) }
            )
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopStatusCard(
                kind: .attention,
                title: "\(envelope.request.clientName) wants to use your library",
                message: "It returns to \(envelope.request.redirectOrigin). Allow it only if you just started connecting it.",
                icon: AnyView(DesktopIdentityIcon(art: DesktopAssistantBrand.art(for: envelope.request.clientName), size: 28))
            )
            DesktopSection(title: "What it can do") {
                if models.hasAnswerModel == false { DesktopNoAnswerModelNotice() }
                DesktopRowGroup {
                    toggle("Ask questions", detail: "Omnesis answers from your library", isOn: $authorization.allowAnswers)
                        .disabled(envelope.request.requiresAnswer)
                    if authorization.allowAnswers {
                        DesktopRowSeparator()
                        toggle(
                            "Check answers first",
                            detail: overview.policyFamilies.isEmpty
                                ? "Add a privacy policy to check answers before they leave"
                                : authorization.reviewedAnswers
                                ? "Answers follow your privacy policy before they leave"
                                : "Answers leave without a privacy check",
                            isOn: $authorization.reviewedAnswers
                        )
                        .disabled(overview.policyFamilies.isEmpty)
                        if authorization.reviewedAnswers, overview.policyFamilies.count > 1 {
                            DesktopRowSeparator()
                            Picker("Privacy policy", selection: $authorization.policyFamilyId) {
                                ForEach(overview.policyFamilies) { policy in Text(policy.name).tag(policy.id) }
                            }.padding(DesktopDesignTokens.Space.medium)
                        }
                        DesktopRowSeparator()
                        DesktopAssistantApprovalPicker(choice: $authorization.mcpElicitation)
                        if store.approvals.features.watches {
                            DesktopRowSeparator()
                            DesktopAssistantWatchPicker(choice: $authorization.watches)
                        }
                    }
                    DesktopRowSeparator()
                    toggle(
                        "Read original documents",
                        detail: "The assistant sees the text itself, unchecked",
                        isOn: $authorization.allowDirect
                    )
                }
            }
            DesktopSection(title: "Which sources") {
                if authorization.allowAnswers && authorization.allowDirect && overview.sourceFilters?.enabled == true {
                    Toggle("Choose sources and filters separately for asking and reading", isOn: $authorization.separateSources)
                    if authorization.separateSources {
                        Text("Turn this off to apply the same sources and filters to reading as to asking.")
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    }
                }
                if authorization.allowAnswers && authorization.allowDirect && authorization.separateSources {
                    Text("For asking questions")
                    sourcePicker(direct: false)
                    Text("For reading documents")
                    sourcePicker(direct: true)
                } else {
                    sourcePicker(direct: !authorization.allowAnswers)
                }
            }
            if authorization.needsWatchAccess(in: overview) {
                DesktopInlineNotice(tone: .error, text: DesktopGrantDraft.watchesNeedAnswerMessage)
            }
            HStack(alignment: .top) {
                Spacer()
                DesktopActionButton(title: "Deny", workingTitle: "Denying…", doneTitle: "Denied", showsFailure: false) {
                    try await decide(false)
                }
                DesktopActionButton(title: "Allow", workingTitle: "Allowing…", doneTitle: "Allowed", primary: true, showsFailure: false) {
                    try await decide(true)
                }
                .disabled(!authorization.hasSelectedSources || authorization.needsWatchAccess(in: overview))
                .accessibilityIdentifier("assistant-allow")
            }
        }
        .disabled(authorization.busy)
        .onChange(of: store.approvals.features.watches, initial: true) { _, available in
            if !available { authorization.watches = .off }
        }
        .task(id: context?.id) { await models.load(context) }
    }

    private func toggle(_ title: String, detail: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
        .toggleStyle(.switch).padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 10)
    }

    /// Sends the decision; a refusal is shown once, under the form, and marks the button failed.
    private func decide(_ approve: Bool) async throws {
        guard let context else { throw DesktopAPIError.message("Your library isn’t connected. Try again.") }
        await authorization.decide(
            approve: approve, requestID: requestID, context: context, overview: overview,
            watchesAvailable: store.approvals.features.watches
        )
        if let failure = authorization.failure { throw DesktopAPIError.message(failure) }
        await store.approvals.refresh(context: context)
    }
}

struct DesktopAssistantDecisionView: View {
    let decision: DesktopAgentAuthorization.Decision
    var kind: DesktopAssistantKind = .chatgpt
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            DesktopStatusCard(
                kind: decision == .approved ? .ready : .off,
                title: decision == .approved ? "Permission saved. Return to your assistant’s sign-in window to finish." :
                    "Connection denied. No access was granted."
            )
            if decision == .approved {
                if kind == .chatgpt { DesktopChatGPTFinishInstructions() } else {
                    Text("Then start a new conversation there and ask it to use Omnesis.")
                        .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                }
            }
        }
    }
}
