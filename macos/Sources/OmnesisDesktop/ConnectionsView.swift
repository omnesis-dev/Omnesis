// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

// MARK: - Assistants people connect

/// The assistants the Assistants page offers to connect, each with its own short steps.
enum DesktopAssistantKind: String, CaseIterable, Identifiable {
    case chatgpt, claude, claudeCode, codex, other

    var id: String {
        rawValue
    }

    var title: String {
        switch self {
        case .chatgpt: "ChatGPT"
        case .claude: "Claude"
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .other: "Another assistant"
        }
    }

    var detail: String {
        switch self {
        case .chatgpt: "On the web, Mac or phone"
        case .claude: "Claude.ai and the Claude apps"
        case .claudeCode: "In your terminal or editor"
        case .codex: "OpenAI’s coding assistant"
        case .other: "Any assistant that supports MCP"
        }
    }

    var art: DesktopIdentityArt {
        switch self {
        case .chatgpt, .codex: DesktopAssistantBrand.openAI
        case .claude, .claudeCode: DesktopAssistantBrand.claude
        case .other: DesktopIdentityArt(symbol: "sparkles")
        }
    }

    /// The command an assistant that lives in a terminal needs, copied rather than shown.
    func setupCommand(address: URL) -> String? {
        switch self {
        case .claudeCode: "claude mcp add --transport http --scope user omnesis \(address.absoluteString)"
        case .codex: "codex mcp add omnesis --url \(address.absoluteString) --oauth-resource \(address.absoluteString)"
        default: nil
        }
    }
}

/// Logos for the assistants people connect most, matched on the name the assistant reports.
enum DesktopAssistantBrand {
    static let claude = DesktopIdentityArt(image: svg(claudeMark), symbol: "sparkle")
    static let openAI = DesktopIdentityArt(color: "#10A37F", symbol: "bubble.left.and.text.bubble.right.fill")

    static func art(for name: String?) -> DesktopIdentityArt {
        let name = (name ?? "").lowercased()
        if name.hasPrefix("claude") || name.hasPrefix("anthropic") { return claude }
        if name.hasPrefix("chatgpt") || name.hasPrefix("openai") || name.hasPrefix("codex") { return openAI }
        return DesktopIdentityArt(symbol: "sparkles")
    }

    private static func svg(_ source: String) -> String {
        "data:image/svg+xml;base64," + Data(source.utf8).base64EncodedString()
    }

    private static let claudeMark = """
    <svg fill="#D97757" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/></svg>
    """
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

/// Assistants: what is waiting for you, the assistants already connected, and how to connect another.
struct DesktopAssistantsView: View {
    var context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var connections: DesktopConnections
    @State private var connecting: DesktopAssistantKind?
    @State private var openedAnswer: PrivacyApprovalSummary?
    @State private var openedConnection: AccessPendingRequest?
    @State private var showingPolicies = false
    @State private var renaming: DesktopAssistantEntry?
    @State private var newName = ""
    @State private var actionFailure: String?

    @MainActor init(context: DesktopAPIContext?, connections: DesktopConnections? = nil) {
        self.context = context
        _connections = State(initialValue: connections ?? DesktopConnections())
    }

    private var entries: [DesktopAssistantEntry] {
        connections.overview.map { DesktopAssistantEntry.entries($0) } ?? []
    }

    var body: some View {
        DesktopPage(title: "Assistants", subtitle: "AI assistants that can ask your library questions.") {
            DesktopApprovalsSection(openedAnswer: $openedAnswer, openedConnection: $openedConnection)
            if let failure = actionFailure { DesktopInlineFailure(message: failure) }
            connected
            DesktopSection(title: entries.isEmpty ? "Connect an assistant" : "Connect another assistant") {
                DesktopTileGrid(minimum: 190) {
                    ForEach(DesktopAssistantKind.allCases) { kind in
                        DesktopIconTile(title: kind.title, detail: kind.detail, art: kind.art) { connecting = kind }
                            .accessibilityIdentifier("connect-assistant-\(kind.rawValue)")
                    }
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
        .desktopPage(isPresented: $showingPolicies) { DesktopPrivacyPoliciesView().environment(store) }
        .alert("Rename \(renaming?.name ?? "")", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Rename") { if let entry = renaming { rename(entry) } }
                .disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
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
    }

    @ViewBuilder
    private var connected: some View {
        if connections.overview == nil, let failure = connections.failure {
            DesktopInlineFailure(message: failure)
        } else if connections.overview == nil {
            DesktopLoadingRows(count: 2)
        } else if !entries.isEmpty {
            DesktopSection(title: "Connected") {
                DesktopRowList(items: entries) { entry in
                    DesktopListRow(
                        title: entry.name,
                        detail: entry.detail,
                        art: DesktopAssistantBrand.art(for: entry.clientName ?? entry.name),
                        status: entry.status
                    ) {
                        DesktopRowMenu(label: "Actions for \(entry.name)") {
                            Button("Rename…") {
                                newName = entry.name
                                renaming = entry
                            }
                        }
                    }
                }
            }
        }
    }

    private func reload() {
        context?.run { scope in await connections.load(context: scope) }
    }

    private func rename(_ entry: DesktopAssistantEntry) {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        context?.run { scope in
            do {
                try await scope.mutate("PATCH", "admin/access/principals/\(DesktopDevicesModel.pathPart(entry.principalId))", body: ["name": name])
                actionFailure = nil
                await connections.load(context: scope)
            } catch {
                actionFailure = DesktopPlainFailure.message(error, fallback: "This assistant could not be renamed. Try again.")
            }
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
            } else if let mcp = connections.mcpURL {
                if waiting == nil {
                    addStep(mcp)
                    confirmStep(mcp)
                } else if authorization.busy || authorization.failure == nil {
                    DesktopLoadingRows(count: 3)
                }
            } else if connections.failure == nil {
                DesktopLoadingRows(count: 3)
            }
            if let failure = authorization.failure ?? connections.failure {
                DesktopInlineFailure(message: failure)
            }
        }
        .task(id: context?.id) {
            guard let context else { return }
            await connections.load(context: context)
            if let waiting, let overview = connections.overview, let mcp = connections.mcpURL {
                authorization.requestLookup(id: waiting.id, context: context, overview: overview, expectedResource: mcp)
            }
        }
        .task(id: authorization.decision == .approved) {
            if authorization.decision == .approved { await status.observe(context) }
        }
    }

    @ViewBuilder
    private func addStep(_ mcp: URL) -> some View {
        DesktopSection(title: "1. Add Omnesis to \(kind == .other ? "your assistant" : kind.title)") {
            switch kind {
            case .chatgpt:
                DesktopChatGPTInstructions(mcpURL: mcp)
            case .claude:
                DesktopAssistantSteps(steps: [
                    "On claude.ai or in the Claude app, open Settings, then Connectors.",
                    "Choose Add custom connector, name it Omnesis and paste your library’s address.",
                    "Choose Connect and finish the sign-in that opens.",
                ], address: mcp)
            case .claudeCode, .codex:
                DesktopAssistantSteps(steps: [
                    "Copy the setup command and run it in your terminal.",
                    kind == .codex ? "Codex opens the sign-in by itself." : "In Claude Code, type /mcp, choose omnesis, then Authenticate.",
                ], address: mcp, command: kind.setupCommand(address: mcp))
            case .other:
                DesktopAssistantSteps(steps: [
                    "In your assistant’s settings, add a remote MCP server named Omnesis.",
                    "Paste your library’s address and choose OAuth sign-in.",
                ], address: mcp)
            }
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

/// Numbered steps with the library's address to copy and, for terminal assistants, a command to copy.
struct DesktopAssistantSteps: View {
    let steps: [String]
    let address: URL
    var command: String?

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                DesktopAssistantStep(number: index + 1) { Text(step) }
            }
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                if let command {
                    DesktopCopyButton(title: "Copy setup command", value: command)
                } else {
                    Text(address.absoluteString).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        .lineLimit(1).truncationMode(.middle)
                    DesktopCopyButton(title: "Copy address", value: address.absoluteString)
                }
            }
        }
        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

/// What a connecting assistant may use: reviewed answers by default, the sources you tick, and
/// Allow only once you confirm you started it.
struct DesktopAssistantConsentForm: View {
    let envelope: AccessAuthorizationLookupEnvelope
    let requestID: UUID
    let overview: AccessOverview
    @Bindable var authorization: DesktopAgentAuthorization
    var context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopStatusCard(
                kind: .attention,
                title: "\(envelope.request.clientName) wants to use your library",
                message: "It returns to \(envelope.request.redirectOrigin). Allow it only if you just started connecting it.",
                icon: AnyView(DesktopIdentityIcon(art: DesktopAssistantBrand.art(for: envelope.request.clientName), size: 28))
            )
            DesktopSection(title: "What it can do") {
                DesktopRowGroup {
                    toggle("Ask questions", detail: "Omnesis answers from your library", isOn: $authorization.allowAnswers)
                        .disabled(envelope.request.requiresAnswer)
                    if authorization.allowAnswers {
                        DesktopRowSeparator()
                        toggle("Check answers first", detail: authorization.reviewedAnswers
                            ? "Answers follow your privacy policy before they leave"
                            : "Answers leave without a privacy check", isOn: $authorization.reviewedAnswers)
                            .disabled(overview.policyFamilies.isEmpty)
                        if authorization.reviewedAnswers, overview.policyFamilies.count > 1 {
                            DesktopRowSeparator()
                            Picker("Privacy policy", selection: $authorization.policyFamilyId) {
                                ForEach(overview.policyFamilies) { policy in Text(policy.name).tag(policy.id) }
                            }.padding(DesktopDesignTokens.Space.medium)
                        }
                    }
                    DesktopRowSeparator()
                    toggle("Read original documents", detail: "The assistant sees the text itself, unchecked", isOn: $authorization.allowDirect)
                }
            }
            DesktopSection(title: "Which sources") {
                DesktopRowGroup {
                    let available = overview.sources.filter(\.available)
                    ForEach(Array(available.enumerated()), id: \.element.id) { index, source in
                        if index > 0 { DesktopRowSeparator() }
                        Toggle(isOn: Binding(get: { authorization.allowedSources.contains(source.id) }, set: { enabled in
                            if enabled { authorization.allowedSources.insert(source.id) }
                            else { authorization.allowedSources.remove(source.id) }
                        })) {
                            HStack(spacing: DesktopDesignTokens.Space.medium) {
                                DesktopIdentityIcon(art: store.sourceIdentity(source.id).art, size: 22)
                                Text(source.name).font(DesktopDesignTokens.Typography.body)
                            }
                        }
                        .toggleStyle(.checkbox).padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
                    }
                    DesktopRowSeparator()
                    Toggle("Also sources you add later", isOn: $authorization.includeFutureSources).toggleStyle(.checkbox)
                        .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 8)
                }
            }
            Toggle("I started this connection myself", isOn: $authorization.personallyStarted).toggleStyle(.checkbox)
                .accessibilityIdentifier("assistant-personally-started")
            HStack {
                Spacer()
                Button("Deny") { decide(false) }.buttonStyle(DesktopButtonStyle())
                Button("Allow") { decide(true) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(!authorization.personallyStarted || authorization.allowedSources.isEmpty
                        || (!authorization.allowAnswers && !authorization.allowDirect))
                    .accessibilityIdentifier("assistant-allow")
            }
        }.disabled(authorization.busy)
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

    private func decide(_ approve: Bool) {
        context?.run { scope in
            await authorization.decide(approve: approve, requestID: requestID, context: scope, overview: overview)
            await store.approvals.refresh(context: scope)
        }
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
