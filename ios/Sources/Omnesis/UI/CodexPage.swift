// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Codex on the gateway's computer: signing it in to OpenAI, its program, and removing it.
@available(iOS 17.0, *)
struct CodexPage: View {
    /// What the owner asked for last, so that its row is the one that shows it is working.
    private enum Asked {
        case login, check, cancel, refresh, remove
    }

    /// Nil when the gateway stopped offering Codex.
    let status: CodexBackendStatus?
    /// Kept by the list, so that a login goes on while the owner looks elsewhere.
    @Binding var flow: CodexLoginFlow?
    var actions = BackendsActions()
    var onRemoved: () -> Void = {}

    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.scenePhase) private var scenePhase
    @State private var runtime: GatewaySettingsResource<CodexRuntimeUpdate>
    @State private var outcome: ActionOutcome?
    @State private var asked: Asked?
    @State private var polling = false
    @State private var confirming = false

    init(
        status: CodexBackendStatus?,
        flow: Binding<CodexLoginFlow?>,
        actions: BackendsActions = BackendsActions(),
        runtime: GatewaySettingsResource<CodexRuntimeUpdate>? = nil,
        outcome: ActionOutcome? = nil,
        onRemoved: @escaping () -> Void = {}
    ) {
        self.status = status
        _flow = flow
        self.actions = actions
        self.onRemoved = onRemoved
        _runtime = State(initialValue: runtime ?? .init())
        _outcome = State(initialValue: outcome)
    }

    private var health: BackendHealth {
        status.map { BackendHealth.of($0) } ?? .notConfigured
    }

    private var pending: CodexLoginFlow? {
        flow?.status == "pending" ? flow : nil
    }

    var body: some View {
        Form {
            Section {
                PageHeader(title: "Codex", detail: detail) { StatusLine(text: health.label, color: health.color) }
            }
            if let outcome { Section { GroupedOutcome(outcome) }.groupedRows() }
            if let pending { login(pending) } else if health != .connected, health != .checking { start }
            facts
            CodexRuntimeSection(
                resource: runtime,
                update: { changeRuntime { try await $0.startCodexRuntimeUpdate() } },
                cancel: { changeRuntime { try await $0.cancelCodexRuntimeUpdate() } }
            )
            if status?.configured == true {
                Section {
                    GroupedActionRow(title: String(localized: "Remove Codex"), destructive: true, running: asked == .remove) {
                        confirming = true
                    }
                }
                .groupedRows()
            }
        }
        .groupedPage()
        .disabled(asked != nil)
        .navigationTitle(String(localized: "Coding agent"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: pollKey) {
            // A login finishes on OpenAI's page, so only asking says that it did.
            while !Task.isCancelled, pollKey != nil {
                await poll(byOwner: false)
                try? await Task.sleep(for: .seconds(2))
            }
        }
        .task(id: updating) {
            await loadRuntime()
            while !Task.isCancelled, updating {
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled { await loadRuntime() }
            }
        }
        .onChange(of: updating) { was, now in
            // The models a new runtime offers appear once it is in use.
            if was, !now { Task { await actions.reload() } }
        }
        .alert(String(localized: "Remove Codex?"), isPresented: $confirming) {
            Button(String(localized: "Remove"), role: .destructive, action: remove)
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: """
            This logs Codex out on the gateway's computer. Capabilities that use the Agent model by \
            default go back to it, if it's available. Anything else that uses Codex models stops working until you \
            choose another model.
            """))
        }
    }

    private var detail: String? {
        if let reason = status?.reason, !reason.isEmpty { return reason }
        return health == .connected ? nil : String(localized: """
        Omnesis uses its own Codex login on the gateway's computer. You sign in on OpenAI's page with a one-time code, \
        and Omnesis never sees your password.
        """)
    }

    // MARK: - Signing in

    private var start: some View {
        Section {
            Button(status?.loggedIn == true ? String(localized: "Log in again") : String(localized: "Log in to OpenAI"), action: logIn)
                .buttonStyle(GroupedConfirmButtonStyle())
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
        }
    }

    /// Where to sign in to OpenAI, and the code to give there.
    private func login(_ flow: CodexLoginFlow) -> some View {
        Section {
            if let code = flow.userCode, !code.isEmpty {
                GatewaySettingsCopyRow(text: code, label: String(localized: "One-time code to enter there"), isCode: true)
            }
            if let page = flow.verificationUri.flatMap(URL.init(string:)) {
                Link(destination: page) {
                    GroupedRow(title: String(localized: "Open OpenAI's login page"), titleColor: Theme.accent)
                }
            }
            GroupedActionRow(title: String(localized: "Check login"), running: asked == .check) {
                run(.check) { await poll(byOwner: true) }
            }
            GroupedActionRow(title: String(localized: "Cancel"), running: asked == .cancel, action: cancelLogin)
        } header: {
            GroupHeading(String(localized: "Log in to OpenAI"))
        } footer: {
            if let expires = flow.expiresAt, !expires.isEmpty {
                Text(String(localized: "The code expires \(gatewayTime(expires) ?? expires)."))
            }
        }
        .groupedRows()
    }

    private var pollKey: String? {
        Self.shouldAutoPollLogin(onScreen: scenePhase == .active, flow: flow, status: status) ? flow?.id : nil
    }

    static func shouldAutoPollLogin(onScreen: Bool, flow: CodexLoginFlow?, status: CodexBackendStatus?) -> Bool {
        onScreen && flow?.status == "pending" && status?.loggedIn != true
    }

    private func poll(byOwner: Bool) async {
        guard !polling else { return }
        polling = true
        defer { polling = false }
        do {
            let fresh = try await actions.codexGetLogin()
            flow = fresh
            if fresh?.status == "pending", !byOwner { return }
            let status = try await actions.codexRefresh()
            if status.loggedIn {
                flow = nil
                outcome = ActionOutcome(text: "Codex is logged in.")
            } else if let fresh, fresh.status == "failed" {
                outcome = ActionOutcome(text: fresh.reason ?? status.reason ?? "Codex login failed.", failed: true)
            } else if byOwner {
                outcome = ActionOutcome(text: status.reason ?? "Codex login is not complete yet.", failed: true)
            }
        } catch {
            if byOwner { outcome = ActionOutcome(text: "Codex check failed: \(deviceGatewayMessage(error))", failed: true) }
        }
    }

    // MARK: - What it is

    private var facts: some View {
        Section {
            if let status {
                if health == .connected {
                    GroupedRow(title: String(localized: "Models"), value: status.models.count.formatted())
                }
                if let program = status.program { GroupedRow(title: String(localized: "Program"), caption: program) }
                if let checked = gatewayTime(status.refreshedAt) {
                    GroupedRow(title: String(localized: "Last checked"), caption: checked)
                }
            }
            GroupedActionRow(title: String(localized: "Check status"), running: asked == .refresh, action: refresh)
            if health == .connected, pending == nil {
                GroupedActionRow(title: String(localized: "Log in again"), running: asked == .login, action: logIn)
            }
        }
        .groupedRows()
    }

    private var updating: Bool {
        runtime.value?.operation.map { !$0.finished } ?? false
    }

    private func loadRuntime() async {
        guard let admin = store?.admin else { return }
        await runtime.load { try await admin.codexRuntimeUpdate() }
    }

    private func changeRuntime(_ action: @escaping (AdminClient) async throws -> CodexRuntimeUpdate) {
        guard let admin = store?.admin else { return }
        Task { await runtime.perform("codex") { try await action(admin) } }
    }

    // MARK: - What can be done

    private func run(_ asking: Asked, _ action: @escaping () async -> Void) {
        asked = asking
        outcome = nil
        Task {
            await action()
            asked = nil
        }
    }

    private func logIn() {
        run(.login) {
            do {
                flow = try await actions.codexStartLogin()
            } catch {
                outcome = ActionOutcome(text: "Codex login failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }

    private func cancelLogin() {
        run(.cancel) {
            do {
                let result = try await actions.codexCancelLogin()
                flow = result.flow
                outcome = ActionOutcome(text: result.canceled ? "Codex login canceled." : "No active Codex login.")
            } catch {
                outcome = ActionOutcome(text: "Cancel failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }

    private func refresh() {
        run(.refresh) {
            do {
                let status = try await actions.codexRefresh()
                outcome = status.status == "ok"
                    ? ActionOutcome(text: "Codex model list refreshed.")
                    : ActionOutcome(text: status.reason ?? "Codex is not reachable.", failed: true)
            } catch {
                outcome = ActionOutcome(text: "Codex refresh failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }

    private func remove() {
        run(.remove) {
            do {
                _ = try await actions.codexRemove()
                flow = nil
                onRemoved()
            } catch {
                outcome = ActionOutcome(text: "Remove failed: \(deviceGatewayMessage(error))", failed: true)
            }
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Codex, signing in") {
    NavigationStack {
        CodexPage(
            status: BackendsPreviewData.codexSignedOut,
            flow: .constant(BackendsPreviewData.codexLogin)
        )
    }
    .environment(AppStore.preview())
}
#endif
#endif
