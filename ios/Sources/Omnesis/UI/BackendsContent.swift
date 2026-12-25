// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The page a row of the Backends list opens.
enum BackendsPage: Hashable {
    case server(String)
    case codex
    case claudeCode
    case providerKey(String)
}

/// Pure layout over a fixed backend list + credential list so the snapshot test
/// exercises the same view tree the live screen renders. Holds what the pages
/// it opens have learned, so that going back and forth loses nothing.
@available(iOS 17.0, *)
struct BackendsContent: View {
    let backends: [ModelManagement.BackendRow]
    /// Nil when the gateway does not offer Codex; not listed until it is configured.
    var codex: CodexBackendStatus?
    /// Nil when the gateway does not offer Claude Code.
    var claudeCode: ClaudeCodeBackendStatus?
    /// The providers that are used with a key rather than a server of their own (e.g. Anthropic).
    var credentials: [ModelCredentialEntry] = []
    var presets: [ProviderPreset] = []
    var actions = BackendsActions()

    @State private var page: BackendsPage?
    @State private var outcome: ActionOutcome?
    @State private var adding = false
    @State private var busy = false
    @State private var checks = BackendChecks()
    @State private var codexLogin: CodexLoginFlow?

    var body: some View {
        Form {
            if let outcome { Section { GroupedOutcome(outcome) }.groupedRows() }
            codingAgents
            servers
            providerKeys
        }
        .groupedPage(startsWithHeading: outcome == nil)
        .navigationDestination(item: $page) { opened($0) }
        .sheet(isPresented: $adding) {
            AddBackendSheet(presets: presets, codex: codex, onAdd: add) { open(.codex) }.omnesisColorScheme()
        }
    }

    // MARK: - The groups

    @ViewBuilder
    private var codingAgents: some View {
        let codex = codex.flatMap { $0.configured ? $0 : nil }
        if codex != nil || claudeCode != nil {
            Section {
                if let codex {
                    let health = BackendHealth.of(codex)
                    row(
                        "Codex",
                        caption: health == .connected ? ModelManagement.modelCount(codex.models.count) : codex.reason,
                        logo: "codex",
                        health: health,
                        page: .codex
                    )
                }
                if let claudeCode {
                    let health = BackendHealth.of(claudeCode)
                    row(
                        "Claude Code",
                        caption: health == .connected
                            ? ModelManagement.modelCount(claudeCode.models?.count ?? 0)
                            : health == .checking ? nil : claudeCode.headline,
                        logo: "claude-code",
                        health: health,
                        page: .claudeCode
                    )
                }
            } header: {
                GroupHeading(String(localized: "Coding agents"))
            }
            .groupedRows()
        }
    }

    private var servers: some View {
        Section {
            if backends.isEmpty {
                GatewaySettingsNote(text: String(localized:
                    "No model servers yet. Add one to use any OpenAI-compatible server, on your network or in the cloud."))
            }
            ForEach(backends) { server in
                row(
                    server.key,
                    caption: server.status.shownURL.map(ModelManagement.displayHost),
                    logo: server.key,
                    health: checks.probes[server.key] == .probing ? .checking : BackendHealth.of(server.status),
                    otherwise: server.status.servesOpenAI ? nil : String(localized: "Decisions only"),
                    confidential: server.status.isConfidential,
                    page: .server(server.key)
                )
            }
            GroupedActionRow(title: String(localized: "Add backend"), symbol: "plus", running: busy) { adding = true }
                .accessibilityIdentifier("backends.add")
        } header: {
            GroupHeading(String(localized: "Model servers"))
        } footer: {
            if credentials.isEmpty { shared }
        }
        .groupedRows()
    }

    @ViewBuilder
    private var providerKeys: some View {
        if !credentials.isEmpty {
            Section {
                ForEach(credentials) { entry in
                    GroupedOpenRow { open(.providerKey(entry.fileKey)) } label: {
                        GroupedRow(title: entry.providerName, value: entry.keyLabel, logo: entry.providerType)
                    }
                }
            } header: {
                GroupHeading(String(localized: "Provider keys"))
            } footer: {
                shared
            }
            .groupedRows()
        }
    }

    private var shared: some View {
        Text(String(localized: "Shared by every model. After adding one, choose its models in Models."))
    }

    private func row(
        _ title: String,
        caption: String?,
        logo: String,
        health: BackendHealth?,
        otherwise: String? = nil,
        confidential: Bool = false,
        page: BackendsPage
    )
        -> some View {
        GroupedOpenRow { open(page) } label: {
            GroupedRow(
                title: title,
                caption: caption?.isEmpty == true ? nil : caption,
                value: health?.label ?? otherwise,
                valueColor: health?.rowColor ?? Theme.textSecondary,
                logo: logo,
                shield: confidential ? .title : nil
            )
        }
    }

    // MARK: - The pages

    /// What happened on this page is not about the one that opens.
    private func open(_ next: BackendsPage) {
        outcome = nil
        page = next
    }

    private func leave(_ said: String) {
        outcome = ActionOutcome(text: said)
        page = nil
    }

    @ViewBuilder
    private func opened(_ page: BackendsPage) -> some View {
        switch page {
        case .server(let key):
            BackendPage(
                name: key,
                row: backends.first { $0.key == key },
                checks: $checks,
                actions: actions,
                onRemoved: { leave("Removed backend \"\(key)\".") }
            )
        case .codex:
            CodexPage(status: codex, flow: $codexLogin, actions: actions, onRemoved: { leave("Removed Codex backend.") })
        case .claudeCode:
            if let claudeCode { ClaudeCodePage(status: claudeCode, onChanged: actions.reload) }
        case .providerKey(let fileKey):
            if let entry = credentials.first(where: { $0.fileKey == fileKey }) {
                ProviderKeyPage(entry: entry, actions: actions)
            }
        }
    }

    private func add(_ backend: NewHttpBackend) {
        adding = false
        busy = true
        outcome = nil
        Task {
            defer { busy = false }
            do {
                try await actions.add(backend)
                let decisions = backend.decision == nil ? "" : " with its decision models"
                outcome = ActionOutcome(text: "Added backend \"\(backend.key)\"\(decisions).")
            } catch {
                outcome = ActionOutcome(text: "Add failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }
}
#endif
